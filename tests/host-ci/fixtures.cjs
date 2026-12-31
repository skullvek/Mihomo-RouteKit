'use strict';
// Only invoked by check.sh in CI. Node is a reference for CVR, not a substitute for Boa.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {SCRIPTS, fixture, execute} = require('../helpers');
const [action, host, work] = process.argv.slice(2);
assert.equal(process.env.CI, 'true', 'host checks are CI-only');
assert.ok(['cvr', 'concord'].includes(host));
const write = (name, value) => fs.writeFileSync(path.join(work, name), JSON.stringify(value, null, 2) + '\n');
const read = name => JSON.parse(fs.readFileSync(path.join(work, name), 'utf8'));
const clone = value => JSON.parse(JSON.stringify(value));

// Expected targets are independent of the generated rule lines.
const targets = {
  Lan: 'DIRECT', OpenAI: 'ChatGPT', Claude: 'Claude', Gemini: 'Gemini / NotebookLM',
  ChinaAIInternational: '国产 AI 国际版', IPCheck: '全球手动', CustomDirect: 'DIRECT',
  CustomProxy: '国外流量', AppleCN: 'DIRECT', MicrosoftCN: 'DIRECT', GamesCN: 'DIRECT',
  GamesDownloadCN: 'DIRECT', Steam: '游戏平台', Epic: '游戏平台', BattleNet: '游戏平台',
  EA: '游戏平台', Ubisoft: '游戏平台', Riot: '游戏平台', Xbox: '游戏平台',
  YouTube: 'YouTube', Google: 'Google', GitHub: 'GitHub', Microsoft: 'Microsoft', Apple: 'Apple',
  Telegram: 'Telegram', WhatsApp: 'WhatsApp', X: 'X', Netflix: '流媒体', Disney: '流媒体',
  PrimeVideo: '流媒体', HBO: '流媒体', Spotify: '流媒体', TikTok: '流媒体',
  China: 'DIRECT', Foreign: '国外流量', LanIP: 'DIRECT', ChinaIP: 'DIRECT',
  GoogleIP: 'Google', TelegramIP: 'Telegram', XIP: 'X', NetflixIP: '流媒体', MetaIP: 'WhatsApp'
};
function contracts(config, input) {
  assert.deepEqual(config.proxies, input.proxies);
  const groups = config['proxy-groups'];
  const group = name => { const g = groups.find(g => g.name === name); assert.ok(g, name); return g; };
  for (const name of ['全球手动', '自动选择', '国外流量', 'ChatGPT', 'Claude', 'Gemini / NotebookLM', '国产 AI 国际版']) {
    assert.ok(!(group(name).proxies || []).includes('DIRECT'), name + ' must not allow DIRECT');
  }
  for (const name of ['国外流量', 'ChatGPT', 'Claude', 'Gemini / NotebookLM', '国产 AI 国际版',
    'Google', 'GitHub', 'X', 'YouTube', '流媒体', 'Telegram', 'WhatsApp', 'Microsoft', 'Apple', '游戏平台']) {
    assert.equal(group(name)['default-selected'], '全球手动', name);
  }
  for (const name of ['Microsoft', 'Apple', '游戏平台']) assert.ok(group(name).proxies.includes('DIRECT'), name);
  assert.equal(group('漏网之鱼').proxies[0], '国外流量');
  assert.deepEqual(group('广告拦截').proxies, ['REJECT', 'PASS']);
  assert.equal(group('广告拦截')['default-selected'], 'REJECT');
  assert.equal(groups.filter(g => g.type === 'url-test' && g.hidden).length, 2);
  assert.equal(config.rules.length, host === 'cvr' ? 99 : 101);
  assert.ok(config.rules.includes('RULE-SET,SKULL_ChinaIP,DIRECT,no-resolve'));
  assert.ok(config.rules.includes('DOMAIN-SUFFIX,cn.pool.ntp.org,DIRECT'));
  assert.deepEqual(config.rules.slice(-2), ['MATCH,漏网之鱼', 'MATCH,REJECT']);
  assert.equal(config.dns['enhanced-mode'], 'fake-ip');
  assert.equal(config.dns['fake-ip-range'], '198.18.0.1/16');
  assert.equal(config.dns['fake-ip-filter-mode'], 'blacklist');
  assert.ok(config.dns['fake-ip-filter'].includes('+.pool.ntp.org'));
  assert.deepEqual(config.dns['default-nameserver'], ['https://223.5.5.5/dns-query', 'https://223.6.6.6/dns-query']);
  assert.ok(!Object.hasOwn(config.dns, 'direct-nameserver'));
  assert.equal(config.dns['direct-nameserver-follow-policy'], true);
  assert.ok(config.dns.nameserver.every(s => s.endsWith('#国外流量')));
  assert.ok(config.dns['proxy-server-nameserver'].every(s => s.endsWith('#DIRECT')));
  if (host === 'cvr') {
    // The sorted host boundary must retain these eleven precedence layers, including aliases.
    const keys = Object.keys(config.dns['nameserver-policy']);
    assert.deepEqual(keys.slice(0, 11).map(k => k.split(':')[0]), [
      'RULE-SET', 'RULE-SEt', 'RULE-SeT', 'RULE-Set', 'RULE-sET', 'RULE-sEt',
      'RULE-seT', 'RULE-set', 'RULe-SET', 'RULe-SEt', 'RULe-SeT'
    ]);
    assert.deepEqual(keys.slice(0, 11), [...keys.slice(0, 11)].sort());
    assert.ok(keys.every(k => /^rule-set:/i.test(k)), 'no bare-domain key before LAN');
    assert.deepEqual(keys.slice(11).map(k => k.split(':')[0]), [
      ...Array(4).fill('RULe-Set'), ...Array(22).fill('RULe-sET'), 'rule-set'
    ]);
    assert.ok(keys.at(-1).endsWith('SKULL_China'));
    for (const key of keys.slice(11)) {
      const foreign = key.startsWith('RULe-sET:');
      assert.ok(config.dns['nameserver-policy'][key].every(url => url.endsWith(foreign ? '#国外流量' : '#DIRECT')));
    }
    for (const key of keys) assert.ok(config['rule-providers'][key.slice(key.indexOf(':') + 1)], key);
    for (const suffix of ['GeminiLocal', 'CoreProxy', 'NtpLocal']) {
      const key = keys.find(k => k.endsWith('SKULL_' + suffix));
      const provider = config['rule-providers'][key.slice(key.indexOf(':') + 1)];
      assert.equal(provider.type, 'inline');
      assert.ok(provider.payload.length > 0);
      if (suffix === 'NtpLocal') assert.deepEqual(provider.payload, ['+.cn.pool.ntp.org']);
    }
    assert.equal(config.tun.enable, input.tun?.enable ?? false);
    assert.equal(config['find-process-mode'], 'strict');
    assert.equal(config.profile['store-selected'], true);
  } else {
    for (const key of ['tun', 'mode', 'unified-delay', 'tcp-concurrent', 'find-process-mode']) {
      assert.deepEqual(config[key], input[key], 'FlClash must preserve ' + key);
    }
    assert.ok(!config['rule-providers'].SKULL_GeminiLocal);
    assert.ok(!config['rule-providers'].SKULL_CoreProxy);
    assert.ok(!config['rule-providers'].SKULL_NtpLocal);
    assert.ok(config.dns['nameserver-policy']['+.cn.pool.ntp.org'].every(url => url.endsWith('#DIRECT')));
    assert.ok(!config.dns['nameserver-policy']['+.pool.ntp.org']);
    assert.equal(Object.keys(config.dns['nameserver-policy'])[0], 'rule-set:SKULL_Lan');
  }
}
function prepare() {
  const base = fixture('direct-proxies');
  if (host === 'concord') {
    // After PASS the Google selector must be usable on both transports.
    for (const proxy of base.proxies) proxy.udp = true;
  }
  const inherited = clone(base);
  inherited.dns = {'fake-ip-filter-mode': 'blacklist', 'fake-ip-filter': ['+.kept.example'],
    'direct-nameserver': ['system'], fallback: ['system']};
  inherited.tun = {enable: false, 'auto-route': false};
  inherited['proxy-groups'] = [{name: 'legacy-host', type: 'select', proxies: ['DIRECT']}];
  inherited['sub-rules'] = {'host-branch': ['DOMAIN,branch.example,legacy-host', 'MATCH,REJECT']};
  const inputs = [{name: 'direct', input: base}, {name: 'inherited', input: inherited}];
  if (host === 'cvr') {
    const collision = clone(base);
    collision['rule-providers'] = {};
    for (const suffix of ['Lan', 'GeminiLocal', 'CoreProxy', 'NtpLocal', 'IPCheck', 'Google', 'GamesCN', 'Foreign', 'China']) {
      collision['rule-providers']['SKULL_' + suffix] = {
        type: 'inline', behavior: 'domain', format: 'text', payload: ['old-' + suffix.toLowerCase() + '.example']
      };
    }
    collision.dns = {'fake-ip-filter-mode': 'whitelist', 'fake-ip-filter': ['+.discarded.example']};
    inputs.push({name: 'provider-collisions', input: collision});
  }
  const script = SCRIPTS[host === 'cvr' ? 0 : 1];
  const cases = inputs.map(({name, input}) => {
    const diagnostics = [];
    const config = execute(script, input, {diagnostics});
    contracts(config, input);
    if (name === 'direct') assert.ok(diagnostics.every(m => m.startsWith('[SKULL] 订阅里没有这些地区的节点')));
    if (name === 'inherited') {
      assert.ok(config.dns['fake-ip-filter'].includes('+.kept.example'));
      assert.equal(config['proxy-groups'].find(g => g.name === 'legacy-host').hidden, true);
      assert.deepEqual(config['sub-rules'], input['sub-rules']);
    }
    if (name === 'provider-collisions') {
      assert.ok(diagnostics.length > 0);
      assert.ok(!config.dns['fake-ip-filter'].includes('+.discarded.example'));
    }
    return {name, input, config, diagnostics};
  });
  const bundle = {script, cases, overlays: {}, probes: []};
  if (host === 'concord') routing(bundle);
  write('cases.json', bundle);
  console.log('Prepared ' + cases.length + ' synthetic ' + host + ' cases for the real Rust host');
}
function routing(bundle) {
  const providers = bundle.cases[0].config['rule-providers'];
  const add = (host, target, extra = {}) => bundle.probes.push({host, target, ...extra});
  const overlay = (name, entry) => (bundle.overlays['SKULL_' + name] ??= []).push(entry);
  const ips = {};
  let next = 1;
  for (const [suffix, target] of Object.entries(targets)) {
    const name = 'SKULL_' + suffix;
    const provider = providers[name];
    assert.ok(provider, name);
    if (provider.type === 'inline') {
      // Check every exact built-in hostname and its subdomain boundary, without any lookup.
      for (const host of provider.payload) {
        add(host, target);
        bundle.probes.push({host: 'boundary.' + host, not_target: target});
      }
    } else if (provider.behavior === 'ipcidr') {
      const ip = '198.51.100.' + next++;
      ips[suffix] = ip;
      overlay(suffix, ip + '/32');
      add('', target, {ip, ip_lookups: 0});
      if (target !== 'DIRECT') add('', 'REJECT', {ip, skip: target, network: 'udp', ip_lookups: 0});
    } else {
      const host = suffix.toLowerCase() + '.example';
      overlay(suffix, host);
      add(host, target, {ip_lookups: 0});
      if (target !== 'DIRECT') {
        add(host, 'REJECT', {skip: target, network: 'udp'});
      }
    }
  }
  for (const [host, sets, target] of [
    ['lan-overlap.example', ['Lan', 'OpenAI'], 'DIRECT'],
    ['ai-overlap.example', ['OpenAI', 'CustomDirect', 'Ads', 'China'], 'ChatGPT'],
    ['direct-overlap.example', ['CustomDirect', 'CustomProxy', 'Ads', 'China'], 'DIRECT'],
    ['proxy-overlap.example', ['CustomProxy', 'Ads', 'China'], '国外流量'],
    // concord_switch.rs drives both ad overlaps via the live selection and tunnel APIs.
    ['ad-service.example', ['Ads', 'Google', 'Foreign'], '广告拦截'],
    ['ad-local.example', ['Ads', 'AppleCN', 'Apple'], '广告拦截'],
    ['foreign-overlap.example', ['Foreign', 'China'], '国外流量'],
    ['domestic-game.example', ['GamesCN', 'Xbox', 'Foreign'], 'DIRECT'],
    ['domestic-apple.example', ['AppleCN', 'Apple', 'Foreign'], 'DIRECT'],
    ['domestic-microsoft.example', ['MicrosoftCN', 'Microsoft', 'Foreign'], 'DIRECT'],
    ['games-overlap.example', ['Xbox', 'Microsoft', 'China'], '游戏平台'],
    ['video-overlap.example', ['YouTube', 'Google'], 'YouTube']
  ]) {
    for (const set of sets) overlay(set, host);
    add(host, target);
  }
  for (const host of ['notebooklm.google', 'aistudio.google.com', 'generativelanguage.googleapis.com',
    'gemini.google.com', 'gemini.google', 'notebooklm.google.com', 'ai.google.dev']) {
    add(host, 'Gemini / NotebookLM');
    add('child.' + host, 'REJECT', {skip: 'Gemini / NotebookLM', network: 'udp'});
  }
  add('today.ai', '国外流量');
  add('child.today.ai', 'REJECT', {skip: '国外流量', network: 'udp'});
  add('api.ipify.org', 'REJECT', {skip: '全球手动', network: 'udp'});
  add('api.z.ai', 'REJECT', {skip: '国产 AI 国际版', network: 'udp'});
  add('foreign-overlap.example', 'REJECT', {skip: '国外流量', network: 'udp'});
  add('cn.pool.ntp.org', 'DIRECT');
  add('0.cn.pool.ntp.org', 'DIRECT', {network: 'udp', port: 123});
  add('pool.ntp.org', '漏网之鱼');
  add('time.pool.ntp.org', '漏网之鱼');
  add('clock.example', '漏网之鱼', {network: 'udp', port: 123});
  add('clock.example', 'REJECT', {network: 'udp', port: 123, skip: '漏网之鱼'});
  add('clock.example', '漏网之鱼', {network: 'tcp', port: 123});
  add('www.cloudflare.com', '全球手动', {kind: 'inner', port: 443});
  add('www.cloudflare.com', 'REJECT', {kind: 'inner', port: 443, skip: '全球手动'});
  add('www.cloudflare.com', '漏网之鱼', {kind: 'http', port: 443});
  add('www.cloudflare.com', '漏网之鱼', {kind: 'inner', port: 80});
  add('www.cloudflare.com', '漏网之鱼', {kind: 'inner', port: 443, network: 'udp'});
  add('www.cloudflare.com.example', '漏网之鱼', {kind: 'inner', port: 443});
  add('unknown.example', 'WhatsApp', {process: 'WhatsApp.exe'});
  add('unknown.example', 'WhatsApp', {process: 'WhatsApp'});
  add('unknown.example', 'REJECT', {process: 'WhatsApp.exe', skip: 'WhatsApp', network: 'udp'});
  add('', 'DIRECT', {ip: '192.168.1.1', ip_lookups: 0});
  add('', 'DIRECT', {ip: '192.168.1.1', process: 'WhatsApp.exe', ip_lookups: 0});
  overlay('Microsoft', '+.github.com');
  overlay('Microsoft', '+.windows.net');
  add('api.github.com', 'GitHub');
  add('openaiassets.blob.core.windows.net', 'ChatGPT');
  add('nas.localdomain', 'DIRECT');
  add('nas.internal', 'DIRECT');
  add('1.1.168.192.in-addr.arpa', 'DIRECT');
  add('1.0.32.172.in-addr.arpa', '漏网之鱼');
  add('www.antdigital.com', 'DIRECT');
  add('cn-beijing.maas.qianwenaiapi.com', 'DIRECT');
  add('www.baidu.com', 'DIRECT');
  add('fallback-only.cn', 'DIRECT');
  add('quiet.example', '漏网之鱼', {resolve: ips.GoogleIP, ip_lookups: 0});
  add('china-ip.example', '漏网之鱼', {resolve: ips.ChinaIP, ip_lookups: 0});
  add('unknown.example', '漏网之鱼');
  add('unknown.example', 'REJECT', {skip: '漏网之鱼'});
}
function verify() {
  const expected = read('cases.json').cases;
  const actual = read('actual.json');
  assert.deepEqual(actual.map(c => c.name), expected.map(c => c.name));
  for (let i = 0; i < expected.length; i++) {
    const {name, config, diagnostics, input} = expected[i];
    assert.deepEqual(actual[i].config, config, name + ': full Node/Boa value comparison');
    assert.deepEqual(actual[i].logs.map(([level, text]) => {
      assert.equal(level, 'error');
      return JSON.parse(text); // CVR console serializes its single argument.
    }), diagnostics, name + ': ordered diagnostics');
    const keys = Object.keys(actual[i].config.dns['nameserver-policy']);
    assert.deepEqual(keys, Object.keys(config.dns['nameserver-policy']).sort(), name + ': real serde_json key order');
    assert.deepEqual(actual[i].policy_keys, Object.keys(config.dns['nameserver-policy']).sort(),
      name + ': original returned YAML Mapping order (before harness JSON serialization)');
    contracts(actual[i].config, input);
  }
  console.log('PASS: actual CVR Boa execution, full values/logs and sorted DNS policy boundary');
}
if (action === 'prepare') prepare();
else if (action === 'verify' && host === 'cvr') verify();
else throw Error('usage: fixtures.cjs {prepare|verify} {cvr|concord} WORK');
