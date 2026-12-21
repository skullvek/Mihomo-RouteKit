'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {execFileSync} = require('node:child_process');
const {ROOT, SCRIPTS, execute, fixture} = require('./helpers');
const {node} = require('./repair-cases');

// Run identical assertions on the shipping code and the candidate. Only the
// specific old behavior is accepted as a failure, not a VM or fixture error.
const BASELINE = '6b876fb424b9244cbfe647a6dcd37f161ee5f7dc';
const oldSources = new Map(SCRIPTS.map(file => [file,
  execFileSync('git', ['show', `${BASELINE}:${file}`], {cwd: ROOT, encoding: 'utf8'})]));
function regression(file, name, check, oldFailure) {
  test(`${file}: ${name} (baseline fails)`, () => {
    assert.throws(() => check((input, options) => execute(file, input, {...options, source: oldSources.get(file)})), oldFailure);
  });
  test(`${file}: ${name}`, () => check((input, options) => execute(file, input, options)));
}

const matchesDomain = (host, pattern) => pattern.startsWith('+.')
  ? host === pattern.slice(2) || host.endsWith(pattern.slice(1))
  : host === pattern;

// Compare the same behavioral assertions against the last release and the candidate.
const auditBaseline = 'ebf465aade507c84b527e7faf70ed4e9be6a4fa8';
function auditRegression(file, name, check, failure) {
  test(`${file}: ${name} (r1 baseline fails)`, () => {
    const source = execFileSync('git', ['show', `${auditBaseline}:${file}`], {cwd: ROOT, encoding: 'utf8'});
    assert.throws(() => check(input => execute(file, input, {source})), failure);
  });
  test(`${file}: ${name}`, () => check(input => execute(file, input)));
}

for (const file of SCRIPTS) {
  auditRegression(file, 'deep retained group chains do not consume the JS call stack', run => {
    const groups = Array.from({length: 6000}, (_, i) => ({name: 'g' + i, type: 'select',
      proxies: [i === 5999 ? '日本01' : 'g' + (i + 1)]}));
    const out = run({proxies: [node('日本01', {'dialer-proxy': 'g0'})], 'proxy-groups': groups});
    assert.equal(out.proxies[0]['dialer-proxy'], 'REJECT');
    assert.equal(out['proxy-groups'].filter(g => g.hidden && /^g[0-9]+$/.test(g.name)).length, groups.length);
  }, /call stack|stack overflow/i);

  auditRegression(file, 'non-scalar types cannot abort an otherwise valid subscription', run => {
    const out = run({proxies: [node('日本01'), {name: 'bad', type: {toString: null}}],
      'proxy-providers': {broken: null}, listeners: {invalid: true}, tunnels: 'invalid'});
    assert.deepEqual(out.proxies.map(p => p.name), ['日本01']);
    assert.deepEqual(out['proxy-providers'], {});
    assert.ok(!out.listeners && !out.tunnels);
  }, /convert object to primitive/i);

  auditRegression(file, 'service DNS beats general CN without overriding domestic services', run => {
    const input = fixture('direct-proxies');
    input['rule-providers'] = {SKULL_Google: {
      type: 'inline', behavior: 'domain', format: 'text', payload: ['old.example']
    }};
    const out = run(input);
    const loaded = {
      __SKULL_RULE__SKULL_Google: ['google-overlap.example'],
      SKULL_Microsoft: ['global-login.example'],
      SKULL_Xbox: ['global-game.example', 'local-cdn.example'],
      SKULL_GamesDownloadCN: ['local-cdn.example'],
      SKULL_China: ['google-overlap.example', 'local-cdn.example', 'domestic.example']
    };
    const entries = Object.entries(out.dns['nameserver-policy']);
    if (file === SCRIPTS[0]) entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    for (const [host, exit] of [['google-overlap.example', '国外流量'], ['local-cdn.example', 'DIRECT'],
      ['global-login.example', '国外流量'], ['global-game.example', '国外流量'],
      ['domestic.example', 'DIRECT'], ['unclassified.example', '国外流量']]) {
      const selected = entries.find(([key]) => {
        const set = /^rule-set:(.+)$/i.exec(key);
        const patterns = set ? set[1].split(',').flatMap(name => loaded[name] || []) : [key];
        return patterns.some(pattern => matchesDomain(host, pattern));
      });
      assert.ok((selected?.[1] || out.dns.nameserver).every(url => url.endsWith('#' + exit)), `DNS egress for ${host}`);
    }
    for (const name of ['Microsoft', 'Apple', '游戏平台']) {
      assert.equal(out['proxy-groups'].find(group => group.name === name)['default-selected'], 'DIRECT');
    }
  }, /DNS egress for google-overlap\.example/);

  auditRegression(file, 'GitHub retains its own route when its download fails', run => {
    const out = run(fixture('direct-proxies'));
    const providers = out['rule-providers'];
    for (const host of ['github.com', 'api.github.com', 'raw.githubusercontent.com', 'github.githubassets.com']) {
      const rules = out.rules.filter(line => /^RULE-SET,SKULL_(?:GitHub|Microsoft),/.test(line));
      const matched = rules.find(rule => {
        const name = rule.split(',')[1];
        const domains = name === 'SKULL_Microsoft' ? ['+.github.com', '+.githubusercontent.com', '+.githubassets.com'] : providers[name].payload || [];
        return domains.some(pattern => matchesDomain(host, pattern));
      });
      assert.equal(matched?.split(',')[2], 'GitHub', `GitHub fallback for ${host}`);
    }
  }, /GitHub fallback for github\.com/);

  auditRegression(file, 'OpenAI retains dedicated content and cloud hosts offline', run => {
    const providers = run(fixture('direct-proxies'))['rule-providers'];
    for (const host of ['cdn.oaistatic.com', 'files.oaiusercontent.com', 'openaiassets.blob.core.windows.net']) {
      assert.ok(providers.SKULL_OpenAI.payload.some(pattern => matchesDomain(host, pattern)), `OpenAI fallback for ${host}`);
    }
    assert.ok(!providers.SKULL_OpenAI.payload.some(pattern => matchesDomain('unrelated.blob.core.windows.net', pattern)));
  }, /OpenAI fallback for cdn\.oaistatic\.com/);

  auditRegression(file, 'known split-horizon and domestic bootstrap names work without caches', run => {
    const providers = run(fixture('direct-proxies'))['rule-providers'];
    assert.ok(providers.SKULL_Lan.payload.some(pattern => matchesDomain('nas.localdomain', pattern)), 'localdomain must stay local offline');
    for (const host of ['www.baidu.com', 'weixin.qq.com', 'www.taobao.com', 'www.bilibili.com', 'portal.xn--fiqz9s']) {
      assert.ok(providers.SKULL_China.payload.some(pattern => matchesDomain(host, pattern)), `domestic fallback for ${host}`);
    }
  }, /localdomain must stay local offline/);

  auditRegression(file, 'filters may empty a retained group without implicitly turning it into DIRECT', run => {
    const out = run({proxies: [node('日本01', {'dialer-proxy': 'legacy'})], 'proxy-groups': [
      {name: 'legacy', type: 'select', proxies: ['日本01'], 'exclude-filter': '^日本01$'}
    ]});
    assert.equal(out['proxy-groups'].find(group => group.name === 'legacy')['empty-fallback'], 'REJECT', 'legacy fallback must fail closed');
    assert.equal(out.proxies[0]['dialer-proxy'], 'legacy');
  }, /legacy fallback must fail closed/);

  auditRegression(file, 'an active static empty fallback participates in dialer cycle checks', run => {
    const out = run({proxies: [node('日本01', {'dialer-proxy': 'legacy'})], 'proxy-groups': [
      {name: 'legacy', type: 'select', proxies: ['DIRECT'], 'exclude-filter': '^DIRECT$', 'empty-fallback': '日本01'}
    ]});
    assert.equal(out.proxies[0]['dialer-proxy'], 'REJECT', 'static fallback dialer loop must be cut');
  }, /static fallback dialer loop must be cut/);

  auditRegression(file, 'invalid inherited Fake-IP references cannot break core loading', run => {
    const out = run({proxies: [node('日本01')], 'rule-providers': {
      valid: {type: 'inline', behavior: 'domain', payload: ['valid.example']},
      ip: {type: 'inline', behavior: 'ipcidr', payload: ['192.0.2.0/24']}
    }, dns: {'fake-ip-filter': ['rule-set:missing', 'rule-set:ip,valid', '', 'bad..example', '+.kept.example']}});
    const filter = out.dns['fake-ip-filter'];
    assert.ok(!filter.includes('rule-set:missing'), 'missing inherited Fake-IP provider must be removed');
    assert.ok(!filter.includes('rule-set:ip,valid') && !filter.includes('') && !filter.includes('bad..example'));
    assert.ok(filter.includes('rule-set:valid') && filter.includes('+.kept.example'));
  }, /missing inherited Fake-IP provider must be removed/);
}

regression(SCRIPTS[0], 'DNS precedence survives host mapping sort', run => {
  const {dns, 'rule-providers': providers} = run(fixture('direct-proxies'));
  // Model loaded rules alongside built-in payloads. Several of these hosts
  // overlap in the actual CN upstream snapshot too.
  const loaded = {
    ...Object.fromEntries(Object.entries(providers).map(([name, provider]) => [name, provider.payload || []])),
    SKULL_China: ['chat.qwen.ai', 'ip.cn', '+.larksuite.com', 'domestic.example', '+.today.ai'],
    SKULL_Lan: [...providers.SKULL_Lan.payload, 'local.ai.google.dev'],
    SKULL_OpenAI: [...providers.SKULL_OpenAI.payload, 'overlap.example'],
    SKULL_Claude: [...providers.SKULL_Claude.payload, 'overlap.example']
  };
  const cases = [
    ['local.ai.google.dev', 'system'], ['ai.google.dev', '#Gemini / NotebookLM'],
    ['overlap.example', '#ChatGPT'], ['chat.qwen.ai', '#国产 AI 国际版'],
    ['ip.cn', '#全球手动'], ['open.larksuite.com', '#国外流量'], ['fresh.today.ai', '#国外流量'],
    ['domestic.example', '#DIRECT'], ['unmatched.example', '#国外流量']
  ];
  const policy = dns['nameserver-policy'];
  for (const keys of [Object.keys(policy).sort(), Object.keys(policy)]) {
    for (const [host, suffix] of cases) {
      const key = keys.find(entry => {
        const names = /^rule-set:(.+)$/i.exec(entry);
        const patterns = names ? names[1].split(',').flatMap(name => loaded[name] || []) : entry.split(',');
        return patterns.some(pattern => matchesDomain(host, pattern));
      });
      const servers = key === undefined ? dns.nameserver : policy[key];
      assert.ok(servers.length && servers.every(server => server.endsWith(suffix)), `${host}: ${key} -> ${servers.join(', ')}`);
    }
  }
}, /local\.ai\.google\.dev: \+\.ai\.google\.dev/);

regression(SCRIPTS[0], 'NTP direct routing and sorted DNS policy match FlClash', run => {
  const {rules, dns, 'rule-providers': providers} = run(fixture('direct-proxies'));
  assert.ok(rules.includes('DOMAIN-SUFFIX,pool.ntp.org,DIRECT'), 'CVR NTP domain rule');
  assert.ok(rules.includes('AND,((NETWORK,UDP),(DST-PORT,123)),DIRECT'), 'CVR NTP UDP/123 rule');
  const policy = dns['nameserver-policy'];
  for (const keys of [Object.keys(policy).sort(), Object.keys(policy)]) {
    const key = keys.find(entry => {
      const match = /^rule-set:(.+)$/i.exec(entry);
      const patterns = match ? match[1].split(',').flatMap(name => providers[name]?.payload || []) : entry.split(',');
      return patterns.some(pattern => matchesDomain('0.pool.ntp.org', pattern));
    });
    const servers = key === undefined ? dns.nameserver : policy[key];
    assert.ok(servers.length && servers.every(server => server.endsWith('#DIRECT')), `0.pool.ntp.org: ${key}`);
  }
}, /CVR NTP domain rule/);

for (const file of SCRIPTS) {
  regression(file, 'service rules guard unsupported UDP, LAN IP precedes WhatsApp process, and China/LAN IP keep offline fallbacks', run => {
    const {rules, 'rule-providers': providers} = run(fixture('direct-proxies'));
    assert.equal(rules.indexOf('RULE-SET,SKULL_Lan,DIRECT') + 1, rules.indexOf('RULE-SET,SKULL_LanIP,DIRECT,no-resolve'), 'LAN IP precedes process rules');
    assert.ok(rules.indexOf('RULE-SET,SKULL_LanIP,DIRECT,no-resolve') < rules.indexOf('PROCESS-NAME,WhatsApp.exe,WhatsApp'), 'LAN IP precedes WhatsApp process');
    assert.equal(rules[rules.indexOf('RULE-SET,SKULL_Google,Google') + 1], 'RULE-SET,SKULL_Google,REJECT', 'Google UDP guard');
    assert.equal(rules[rules.indexOf('RULE-SET,SKULL_GoogleIP,Google,no-resolve') + 1], 'RULE-SET,SKULL_GoogleIP,REJECT,no-resolve', 'Google IP UDP guard');
    assert.deepEqual(providers.SKULL_China.payload.slice(0, 2), ['+.cn', '+.xn--fiqs8s'], 'China offline fallback');
    assert.ok(providers.SKULL_LanIP.payload?.includes('192.168.0.0/16'), 'LAN IP offline fallback');
  }, /LAN IP precedes process rules/);
  regression(file, 'bounded diagnostics retain a configuration and the total count', run => {
    const proxies = Array.from({length: 1000}, (_, i) => node(`诊断-${i}`, {'dialer-proxy': '自动选择'}));
    const messages = [];
    const out = run({proxies}, {console: {error(message) {
      if (messages.length >= 1000) throw new Error('host log count exceeded');
      messages.push(message);
    }}});
    assert.ok(out.proxies.every(proxy => proxy['dialer-proxy'] === 'REJECT'));
    assert.ok(messages.length <= 65, 'details and summary stay in the script budget');
    assert.match(messages.at(-1), /本次共 1000 处异常.*省略/);
  }, /host log count exceeded/);

  test(`${file}: repeated errors leave room for other repairs and preserve their totals`, () => {
    const diagnostics = [];
    const proxies = Array.from({length: 90}, (_, i) => node(`日本${i}`, {'dialer-proxy': 'unknown'}));
    execute(file, {proxies, 'sub-rules': {self: ['SUB-RULE,(NETWORK,UDP),self']}}, {diagnostics});
    assert.equal(diagnostics.filter(message => message.includes('代理依赖不存在')).length, 8);
    assert.ok(diagnostics.some(message => message.includes('形成循环')));
    assert.match(diagnostics.at(-1), /本次共 91 处异常.*省略 82 条日志.*缺失依赖 90.*子规则 1/);
  });

  test(`${file}: automatic groups share measurements without overriding provider settings`, () => {
    const input = fixture('provider-only');
    const provider = input['proxy-providers'].airport;
    for (const health of [
      {enable: false, url: 'https://probe.example/ping', interval: 1200, lazy: false, timeout: 3500, 'expected-status': 200},
      {enable: true, url: '  ', interval: -1}, {enable: false, url: {}, interval: 0.5}
    ]) {
      provider['health-check'] = health;
      const out = execute(file, input);
      const result = out['proxy-providers'].airport['health-check'];
      const url = 'https://www.gstatic.com/generate_204';
      assert.deepEqual(result, health.timeout ? health : {enable: health.enable, url, interval: 600, lazy: true, 'expected-status': 204});
      const tests = out['proxy-groups'].filter(group => group.type === 'url-test');
      assert.ok(tests.length > 1);
      for (const group of tests) {
        assert.deepEqual([group.url, group.interval, group.tolerance, group.lazy, group['expected-status']], [url, 600, 80, true, 204]);
      }
    }
  });

  test(`${file}: a rule cache alias never replaces the inherited Fake-IP reference`, () => {
    const name = 'SKULL_FakeIPFilter';
    const inherited = {type: 'inline', behavior: 'domain', format: 'text', payload: ['local.example']};
    const out = execute(file, {proxies: [node('JP1')], dns: {'fake-ip-filter': ['rule-set:' + name]},
      'rule-providers': {[name]: inherited, ['__SKULL_RULE__' + name]: inherited}});
    assert.deepEqual(out['rule-providers'][name], inherited);
    assert.equal(out['rule-providers']['___SKULL_RULE__' + name].type, 'http');
    assert.deepEqual(out.dns['fake-ip-filter'].slice(0, 2), ['rule-set:___SKULL_RULE__' + name, 'rule-set:' + name]);
  });

  regression(file, 'oversized diagnostic text is bounded', run => {
    const huge = '中'.repeat(400000);
    const messages = [];
    const out = run({proxies: [node('日本01', {'dialer-proxy': huge})]}, {console: {error(message) {
      if (Buffer.byteLength(message, 'utf8') > 1024 * 1024) throw new Error('host log byte budget exceeded');
      messages.push(message);
    }}});
    assert.equal(out.proxies[0]['dialer-proxy'], 'REJECT');
    assert.ok(messages.some(message => message.endsWith('…')));
    assert.ok(messages.every(message => Buffer.byteLength(message, 'utf8') <= 2048));
  }, /host log byte budget exceeded/);

  test(`${file}: diagnostic limit includes the ellipsis and preserves surrogate pairs`, () => {
    const prefix = '代理依赖不存在：';
    const suffix = '，已替换为 REJECT';
    const exact = 'a'.repeat(640 - prefix.length - suffix.length);
    const cut = 'a'.repeat(638 - prefix.length);
    const targets = [exact, exact + 'x', cut + '🌐', cut + 'a🌐'];
    const diagnostics = [];
    const proxies = targets.map((target, i) => node(`日本${i}`, {'dialer-proxy': target}));
    execute(file, {proxies}, {diagnostics});
    const details = diagnostics.filter(line => line.startsWith('[SKULL] ' + prefix))
      .map(line => line.slice('[SKULL] '.length));
    assert.deepEqual(details, [prefix + exact + suffix, (prefix + exact + 'x' + suffix).slice(0, 639) + '…',
      prefix + cut + '…', prefix + cut + 'a…']);
    assert.ok(details.every(line => line.length <= 640 && line.isWellFormed()));
  });

  regression(file, 'unavailable host console cannot abort repairs', run => {
    let attempts = 0;
    const out = run({proxies: [node('日本01', {'dialer-proxy': 'not-found'})]}, {console: {error() {
      attempts += 1;
      throw new Error('host console unavailable');
    }}});
    assert.equal(out.proxies[0]['dialer-proxy'], 'REJECT');
    assert.equal(attempts, 1);
  }, /host console unavailable/);

  regression(file, 'Gemini entry points stay protected without a rule download', run => {
    const {rules, dns, 'rule-providers': providers} = run(fixture('direct-proxies'));
    for (const host of ['gemini.google.com', 'gemini.google']) {
      const condition = `DOMAIN-SUFFIX,${host}`;
      const route = rules.indexOf(`${condition},Gemini / NotebookLM`);
      assert.ok(route >= 0 && route < rules.indexOf('RULE-SET,SKULL_Google,Google'), `local Gemini route for ${host}`);
      assert.equal(rules[route + 1], `${condition},REJECT`);
      const policy = Object.entries(dns['nameserver-policy']).find(([key]) => {
        const k = /^rule-set:(.+)$/i.exec(key);
        const patterns = k ? k[1].split(',').flatMap(name => {
          const provider = providers[name];
          return provider.type === 'inline' ? provider.payload : [];
        }) : key.split(',');
        return patterns.some(pattern => matchesDomain(host, pattern));
      });
      assert.ok(policy?.[1].every(url => url.endsWith('#Gemini / NotebookLM')), `local Gemini DNS for ${host}`);
    }
  }, /local Gemini route for gemini\.google\.com/);

  regression(file, 'Tunnel shorthand keeps its hidden group and fails closed on missing targets', run => {
    const out = run({proxies: [node('选用节点')],
      'proxy-groups': [{name: 'Google', type: 'select', proxies: ['选用节点']},
        {name: 'sole', type: 'select', proxies: ['选用节点']}],
      tunnels: ['tcp/udp, 127.0.0.1:0, 127.0.0.1:9, Google',
        'tcp,127.0.0.1:0,127.0.0.1:9,missing', 'tcp,127.0.0.1:0,127.0.0.1:9',
        {network: ['udp'], address: '127.0.0.1:0', target: '127.0.0.1:9', proxy: 'Google'},
        'tcp, 127.0.0.1:0, 127.0.0.1:9, sole']});
    assert.equal(out.tunnels[4], 'tcp, 127.0.0.1:0, 127.0.0.1:9, sole');
    assert.equal(out.tunnels[0], 'tcp/udp,127.0.0.1:0,127.0.0.1:9,__SKULL_DEP__Google', 'rewrite shorthand target');
    assert.equal(out.tunnels[1], 'tcp,127.0.0.1:0,127.0.0.1:9,REJECT');
    assert.equal(out.tunnels[2], 'tcp,127.0.0.1:0,127.0.0.1:9');
    assert.equal(out.tunnels[3].proxy, '__SKULL_DEP__Google');
    assert.ok(out['proxy-groups'].some(group => group.name === 'sole' && group.hidden));
    assert.ok(out['proxy-groups'].some(group => group.name === '__SKULL_DEP__Google' && group.hidden));
  }, /rewrite shorthand target/);

  regression(file, 'retained groups repair empty members and static fallback references', run => {
    const out = run({proxies: [node('Google'), node('入口')],
      listeners: [{proxy: 'empty'}, {proxy: 'renamed'}, {proxy: 'invalid'}],
      'proxy-groups': [
        {name: 'empty', type: 'select', proxies: [], use: []},
        {name: 'renamed', type: 'select', proxies: ['DIRECT'], 'empty-fallback': 'Google'},
        {name: 'invalid', type: 'select', proxies: ['DIRECT'], 'empty-fallback': 'renamed'}
      ]});
    const group = name => out['proxy-groups'].find(group => group.name === name);
    assert.deepEqual(group('empty').proxies, ['REJECT'], 'empty groups must be loadable');
    assert.equal(group('renamed')['empty-fallback'], '__SKULL_NODE__Google');
    assert.equal(group('invalid')['empty-fallback'], 'REJECT');
  }, /empty groups must be loadable/);

  regression(file, 'inherited sub-rule cycles are rejected without replacing the conditions', run => {
    const out = run({proxies: [node('日本01')], 'sub-rules': {
      self: ['SUB-RULE,(NETWORK,UDP),self', 'MATCH,DIRECT'],
      alpha: ['SUB-RULE,(DOMAIN,leave.example),beta', 'MATCH,DIRECT'],
      beta: ['SUB-RULE,(DOMAIN,return.example),alpha', 'MATCH,DIRECT']
    }});
    assert.deepEqual(out['sub-rules'].self, ['AND,((NETWORK,UDP)),REJECT', 'MATCH,DIRECT'], 'cut self cycle');
    assert.equal(out['sub-rules'].alpha[0], 'SUB-RULE,(DOMAIN,leave.example),beta');
    assert.equal(out['sub-rules'].beta[0], 'AND,((DOMAIN,return.example)),REJECT');
  }, /cut self cycle/);

  regression(file, 'project providers do not overwrite inherited rule sets', run => {
    const subscription = {type: 'http', behavior: 'domain', format: 'mrs',
      url: 'https://rules.example/old.mrs', path: './ruleset/skull/cn.mrs', proxy: 'DIRECT'};
    const out = run({proxies: [node('日本01')], 'rule-providers': {SKULL_China: subscription},
      'sub-rules': {legacy: ['AND,((NETWORK,TCP),(RULE-SET,SKULL_China)),DIRECT']}});
    assert.deepEqual(out['rule-providers'].SKULL_China, subscription, 'retain inherited rule set');
    const generated = out.rules.find(rule => /^RULE-SET,.*__SKULL_RULE__SKULL_China,DIRECT$/.test(rule))?.split(',')[1];
    assert.ok(generated && generated !== 'SKULL_China');
    assert.notEqual(out['rule-providers'][generated].path, subscription.path);
    assert.ok(Object.keys(out.dns['nameserver-policy']).some(key => key.slice(9).split(',').includes(generated)));
    assert.equal(out['sub-rules'].legacy[0], 'AND,((NETWORK,TCP),(RULE-SET,SKULL_China)),DIRECT');
  }, /retain inherited rule set/);

  regression(file, 'special-purpose outbounds are kept but not offered as regular nodes', run => {
    const special = [{name: '香港拒绝器', type: 'reject'}, {name: '台湾DNS', type: 'dns'},
      {name: '韩国重匹配', type: 'rematch', 'target-rematch-name': 'example'}];
    const out = run({proxies: [node('日本01'), ...special],
      'proxy-providers': {p: {type: 'inline', payload: [{name: '美国拒绝器', type: 'reject'}]}}});
    for (const proxy of special) assert.ok(out.proxies.some(p => p.name === proxy.name));
    assert.deepEqual(out['proxy-groups'].find(group => group.name === '全球手动').proxies, ['日本01'], 'keep only regular manual nodes');
    assert.deepEqual(out['proxy-groups'].filter(group => group.name.endsWith('聚合')).map(group => group.name), ['日本聚合']);
    for (const group of out['proxy-groups'].filter(group => group['include-all'] || group.use)) {
      for (const type of ['Reject', 'Dns', 'Rematch']) assert.ok(group['exclude-type'].split('|').includes(type));
    }
  }, /keep only regular manual nodes/);
}
