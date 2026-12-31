'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const {SCRIPTS, FLCLASH_TRACE, fixture, readRuleList, matchesDomain, execute} = require('./helpers');
const snapshots = require('../src/patch-snapshots.json');
const AI_INTERNATIONAL = '国产 AI 国际版';
const LOCAL_DNS = new Set(['SKULL_GeminiLocal', 'SKULL_CoreProxy', 'SKULL_NtpLocal']);
const INLINE_SKULL_PROVIDERS = new Set(['SKULL_IPCheck', 'SKULL_ChinaAIInternational', ...LOCAL_DNS]);
// Compare the ordered policies at domain granularity, including CVR's three local DNS sets.
function expandedPolicy(config) {
  const entries = [];
  for (const [key, servers] of Object.entries(config.dns['nameserver-policy'])) {
    const set = /^rule-set:(.+)$/i.exec(key)?.[1];
    if (LOCAL_DNS.has(set)) {
      const provider = config['rule-providers'][set];
      assert.equal(provider.type, 'inline');
      assert.equal(provider.behavior, 'domain');
      assert.equal(provider.format, 'text');
      for (const domain of provider.payload) entries.push([domain, servers]);
    } else entries.push([set ? 'rule-set:' + set : key, servers]);
  }
  const result = Object.fromEntries(entries);
  assert.equal(Object.keys(result).length, entries.length, 'duplicate DNS key after expansion');
  return result;
}
const BUILTINS = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'PASS-RULE', 'COMPATIBLE', 'GLOBAL']);
function references(config) {
  const groups = config['proxy-groups'];
  const names = groups.map(g => g.name).concat((config.proxies || []).map(p => p.name));
  assert.equal(new Set(names).size, names.length, 'global names must be unique');
  const known = new Set([...names, ...BUILTINS]);
  const providers = config['rule-providers'];
  const paths = Object.values(providers).map(p => p.path).filter(Boolean);
  assert.equal(new Set(paths).size, paths.length, 'rule provider cache paths must be unique');
  for (const group of groups) {
    for (const ref of group.proxies || []) assert.ok(known.has(ref), `${group.name} -> ${ref}`);
    for (const ref of group.use || []) assert.ok(config['proxy-providers'][ref], `provider ${ref}`);
  }
  for (const proxy of config.proxies || []) {
    if (proxy['dialer-proxy']) assert.ok(known.has(proxy['dialer-proxy']));
  }
  for (const rule of config.rules) {
    const parts = rule.split(',');
    if (parts[0] === 'RULE-SET') assert.ok(providers[parts[1]], `RULE-SET ${parts[1]}`);
    // Logical rules contain nested commas; their outbound is still the last field.
    const target = parts.at(-1) === 'no-resolve' ? parts.at(-2) : parts.at(-1);
    assert.ok(known.has(target), `rule target ${target}`);
  }
  for (const [name, provider] of Object.entries(providers)) {
    if (provider.proxy) assert.ok(known.has(provider.proxy), `download proxy ${name}`);
    if (name.startsWith('SKULL_') && !INLINE_SKULL_PROVIDERS.has(name)) {
      assert.equal(new URL(provider.url).protocol, 'https:');
      assert.ok(provider['size-limit'] > 0);
    }
  }
  const dns = config.dns;
  for (const ref of [...dns['fake-ip-filter'], ...Object.keys(dns['nameserver-policy'])]) {
    if (/^rule-set:/i.test(ref)) {
      for (const name of ref.slice(9).split(',')) {
        assert.ok(providers[name], `DNS provider ${name}`);
        assert.equal(providers[name].behavior, 'domain');
      }
    }
  }
  for (const urls of [dns.nameserver, ...Object.values(dns['nameserver-policy']), dns['default-nameserver'], dns['proxy-server-nameserver']]) {
    for (const url of urls) if (url.includes('#')) assert.ok(known.has(url.split('#')[1]), `DNS exit ${url}`);
  }
}
const airports = [
  ['HKG', '香港'], ['TPE', '台湾'], ['TSA', '台湾'], ['KHH', '台湾'],
  ['SIN', '新加坡'], ['XSP', '新加坡'], ['ICN', '韩国'], ['GMP', '韩国'],
  ['NRT', '日本'], ['HND', '日本'], ['KIX', '日本'], ['CTS', '日本'], ['FUK', '日本'],
  ['LAX', '美国']
];
function matches(group, name) {
  const re = text => new RegExp(text.replace(/^\(\?i\)/, ''), 'i');
  return (!group.filter || re(group.filter).test(name)) &&
    (!group['exclude-filter'] || !re(group['exclude-filter']).test(name));
}
for (const file of SCRIPTS) {
  for (const name of ['direct-proxies', 'provider-only', 'mixed-provider', 'naming-conflict', 'dialer-loop']) {
    test(`${file}: references / ${name}`, () => references(execute(file, fixture(name))));
  }
  test(`${file}: empty subscription preserved`, () => {
    const input = {rules: ['MATCH,DIRECT'], dns: {enable: false}};
    const diagnostics = [];
    assert.deepEqual(execute(file, input, {diagnostics}), input);
    assert.deepEqual(diagnostics, []);
  });
  test(`${file}: invalid provider-only subscriptions report the full count`, () => {
    const diagnostics = [];
    const invalid = Object.fromEntries(Array.from({length: 11}, (_, i) => ['provider-' + i, null]));
    const out = execute(file, {'proxy-providers': invalid}, {diagnostics});
    assert.deepEqual(out, {'proxy-providers': {}});
    assert.equal(diagnostics.length, 9);
    assert.match(diagnostics.at(-1), /本次共 11 处异常.*已省略 3 条日志.*代理提供者 11/);
  });
  test(`${file}: core design contracts`, () => {
    const c = execute(file, fixture('direct-proxies'));
    assert.equal(Object.keys(c['rule-providers']).filter(name => name.startsWith('SKULL_')).length, file === SCRIPTS[0] ? 47 : 44);
    // 香港 + 美国两个地区：4 基础 + 4 AI + 10 服务 + 1 广告拦截 + 2 聚合 + 2 隐藏自动。
    assert.equal(c['proxy-groups'].length, 23);
    assert.deepEqual(c['proxy-groups'].slice(17, 20).map(g => g.name), ['游戏平台', '广告拦截', '香港聚合']);
    const ads = c['proxy-groups'][18];
    assert.equal(ads.type, 'select');
    assert.ok(!ads.hidden);
    assert.deepEqual(ads.proxies, ['REJECT', 'PASS']);
    assert.equal(ads['default-selected'], 'REJECT');
    const regionNames = c['proxy-groups'].map(g => g.name).filter(name => /聚合$|^其他地区$/.test(name));
    assert.deepEqual(regionNames, ['香港聚合', '美国聚合']);
    const proxyOnly = ['ChatGPT', 'Claude', 'Gemini / NotebookLM', AI_INTERNATIONAL, '国外流量'];
    for (const name of [...proxyOnly, 'Google', 'GitHub', 'Microsoft', 'Apple', 'Telegram', 'X', 'YouTube', '流媒体', 'WhatsApp', '游戏平台']) {
      const group = c['proxy-groups'].find(g => g.name === name);
      assert.equal(group['default-selected'], '全球手动', name);
      const options = group.proxies;
      assert.deepEqual(options, [
        '全球手动', '自动选择', '香港聚合', '美国聚合',
        ...(proxyOnly.includes(name) ? [] : ['DIRECT'])
      ], name);
    }
    assert.deepEqual(c['proxy-groups'].slice(4, 8).map(g => g.name), proxyOnly.slice(0, 4));
    assert.equal(c['proxy-groups'].find(g => g.name === AI_INTERNATIONAL).type, 'select');
    for (const provider of ['SKULL_Netflix', 'SKULL_Disney', 'SKULL_PrimeVideo', 'SKULL_HBO', 'SKULL_Spotify', 'SKULL_TikTok']) {
      assert.ok(c.rules.includes(`RULE-SET,${provider},流媒体`), provider);
    }
    assert.ok(c.rules.includes('RULE-SET,SKULL_WhatsApp,WhatsApp'));
    assert.ok(c.rules.includes('RULE-SET,SKULL_MetaIP,WhatsApp,no-resolve'));
    assert.equal(c.rules.indexOf('RULE-SET,SKULL_Lan,DIRECT') + 1, c.rules.indexOf('RULE-SET,SKULL_LanIP,DIRECT,no-resolve'));
    assert.ok(c.rules.indexOf('RULE-SET,SKULL_LanIP,DIRECT,no-resolve') < c.rules.indexOf('PROCESS-NAME,WhatsApp.exe,WhatsApp'), 'LAN IP must precede process rules');
    assert.ok(c.rules.indexOf('PROCESS-NAME,WhatsApp.exe,WhatsApp') < c.rules.indexOf('RULE-SET,SKULL_OpenAI,ChatGPT'), 'process rule must precede service rules');
    assert.equal(c.rules.filter(rule => rule.endsWith(',流媒体') || rule === 'RULE-SET,SKULL_NetflixIP,流媒体,no-resolve').length, 7);
    assert.deepEqual(c['proxy-groups'].find(g => g.name === '漏网之鱼').proxies, ['国外流量', '全球手动', '自动选择', 'DIRECT']);
    assert.ok(c.rules.includes('RULE-SET,SKULL_ChinaIP,DIRECT,no-resolve'));
    assert.deepEqual(c.rules.slice(-2), ['MATCH,漏网之鱼', 'MATCH,REJECT']);
    assert.deepEqual(c.dns.nameserver, ['https://1.1.1.1/dns-query#国外流量', 'https://8.8.8.8/dns-query#国外流量']);
    assert.deepEqual(c.dns['proxy-server-nameserver'], ['https://dns.alidns.com/dns-query#DIRECT', 'https://doh.pub/dns-query#DIRECT']);
    assert.deepEqual(c.dns['default-nameserver'], ['https://223.5.5.5/dns-query', 'https://223.6.6.6/dns-query']);
    assert.equal(c.dns['direct-nameserver-follow-policy'], true);
    assert.ok(!Object.hasOwn(c.dns, 'direct-nameserver'));
  });
  test(`${file}: domestic exceptions, international services and general CN use separate DNS tiers`, () => {
    const config = execute(file, fixture('direct-proxies'));
    const policy = expandedPolicy(config);
    const order = Object.keys(policy);
    const cn = order.indexOf('rule-set:SKULL_China');
    const local = ['AppleCN', 'MicrosoftCN', 'GamesCN', 'GamesDownloadCN'];
    const services = config.rules.slice(config.rules.indexOf('RULE-SET,SKULL_Steam,游戏平台'),
      config.rules.indexOf('RULE-SET,SKULL_Foreign,国外流量')).filter(rule => !rule.endsWith(',REJECT'));
    assert.equal(services.length, 21);
    for (const suffix of local) {
      const key = 'rule-set:SKULL_' + suffix;
      assert.ok(order.indexOf(key) > order.indexOf('rule-set:SKULL_CustomProxy'));
      assert.deepEqual(policy[key], config.dns['proxy-server-nameserver']);
    }
    for (const name of [...services.map(rule => rule.split(',')[1]), 'SKULL_Foreign']) {
      const key = 'rule-set:' + name;
      assert.ok(order.indexOf(key) < cn && local.every(k => order.indexOf(key) > order.indexOf('rule-set:SKULL_' + k)), name);
      assert.deepEqual(policy[key], config.dns.nameserver, name);
    }
    assert.deepEqual(policy['rule-set:SKULL_China'], config.dns['proxy-server-nameserver']);
    assert.equal(config.dns.fallback, undefined);
  });

  test(`${file}: mandatory proxy routes reject an unsupported UDP outbound before weaker matches`, () => {
    const {rules} = execute(file, fixture('direct-proxies'));
    assert.equal(rules.length, file === SCRIPTS[0] ? 99 : 101);
    const gemini = rules.filter(rule => rule.startsWith('DOMAIN-SUFFIX,') && rule.endsWith(',Gemini / NotebookLM'));
    assert.equal(gemini.length, 7);
    const guarded = [
      'PROCESS-NAME,WhatsApp.exe,WhatsApp', 'PROCESS-NAME,WhatsApp,WhatsApp',
      ...gemini, 'RULE-SET,SKULL_OpenAI,ChatGPT', 'RULE-SET,SKULL_Claude,Claude',
      'RULE-SET,SKULL_Gemini,Gemini / NotebookLM', `RULE-SET,SKULL_ChinaAIInternational,${AI_INTERNATIONAL}`,
      'DOMAIN-SUFFIX,today.ai,国外流量',
      'RULE-SET,SKULL_IPCheck,全球手动', 'RULE-SET,SKULL_CustomProxy,国外流量',
      'RULE-SET,SKULL_Steam,游戏平台', 'RULE-SET,SKULL_Epic,游戏平台', 'RULE-SET,SKULL_BattleNet,游戏平台',
      'RULE-SET,SKULL_EA,游戏平台', 'RULE-SET,SKULL_Ubisoft,游戏平台', 'RULE-SET,SKULL_Riot,游戏平台', 'RULE-SET,SKULL_Xbox,游戏平台',
      'RULE-SET,SKULL_YouTube,YouTube', 'RULE-SET,SKULL_Google,Google', 'RULE-SET,SKULL_GitHub,GitHub',
      'RULE-SET,SKULL_Microsoft,Microsoft', 'RULE-SET,SKULL_Apple,Apple', 'RULE-SET,SKULL_Telegram,Telegram',
      'RULE-SET,SKULL_WhatsApp,WhatsApp', 'RULE-SET,SKULL_X,X',
      'RULE-SET,SKULL_Netflix,流媒体', 'RULE-SET,SKULL_Disney,流媒体', 'RULE-SET,SKULL_PrimeVideo,流媒体',
      'RULE-SET,SKULL_HBO,流媒体', 'RULE-SET,SKULL_Spotify,流媒体', 'RULE-SET,SKULL_TikTok,流媒体',
      'RULE-SET,SKULL_Foreign,国外流量'
    ];
    for (const rule of guarded) {
      const index = rules.indexOf(rule);
      assert.ok(index >= 0, rule);
      assert.equal(rules[index + 1], rule.slice(0, rule.lastIndexOf(',') + 1) + 'REJECT');
    }
    const guardedIps = [
      'RULE-SET,SKULL_GoogleIP,Google,no-resolve', 'RULE-SET,SKULL_TelegramIP,Telegram,no-resolve',
      'RULE-SET,SKULL_XIP,X,no-resolve', 'RULE-SET,SKULL_NetflixIP,流媒体,no-resolve',
      'RULE-SET,SKULL_MetaIP,WhatsApp,no-resolve'
    ];
    for (const rule of guardedIps) {
      const index = rules.indexOf(rule);
      assert.ok(index >= 0, rule);
      assert.equal(rules[index + 1], rule.replace(/,[^,]+,no-resolve$/, ',REJECT,no-resolve'));
    }
  });
  test(`${file}: Gemini suffixes use their routed DNS group and critical sets have local fallback`, () => {
    const out = execute(file, fixture('direct-proxies'));
    const policy = expandedPolicy(out);
    const keys = Object.keys(policy);
    assert.ok(keys.indexOf('rule-set:SKULL_Lan') < keys.indexOf('+.ai.google.dev'));
    for (const domain of ['notebooklm.google', 'notebooklm.google.com', 'aistudio.google.com', 'ai.google.dev', 'generativelanguage.googleapis.com', 'gemini.google.com', 'gemini.google']) {
      assert.deepEqual(policy['+.' + domain], policy['rule-set:SKULL_Gemini']);
      assert.ok(keys.indexOf('+.' + domain) < keys.indexOf('rule-set:SKULL_China'));
    }
    const providers = out['rule-providers'];
    const lan = providers.SKULL_Lan.payload;
    for (const host of ['localhost', 'router.lan', 'nas.local', 'nas.home.arpa', 'nas.localdomain', 'app.localhost',
      'localhost.ptlogin2.qq.com', 'localhost.sec.qq.com', 'localhost.weixin.qq.com', 'localhost.work.weixin.qq.com',
      'nas.internal', '2.0.0.10.in-addr.arpa', '1.0.0.127.in-addr.arpa', '2.1.168.192.in-addr.arpa',
      '2.1.254.169.in-addr.arpa', '1.1.16.172.in-addr.arpa', '1.1.31.172.in-addr.arpa',
      '1.1.64.100.in-addr.arpa', '1.1.127.100.in-addr.arpa', '1.d.f.ip6.arpa', '1.8.e.f.ip6.arpa',
      '1.' + '0.'.repeat(31) + 'ip6.arpa']) assert.ok(lan.some(pattern => matchesDomain(host, pattern)), host);
    for (const host of ['1.1.15.172.in-addr.arpa', '1.1.32.172.in-addr.arpa', '1.1.63.100.in-addr.arpa',
      '1.1.128.100.in-addr.arpa', '8.8.8.8.in-addr.arpa', '1.0.0.2.ip6.arpa']) {
      assert.ok(!lan.some(pattern => matchesDomain(host, pattern)), host);
    }
    assert.deepEqual(providers.SKULL_China.payload, [
      '+.cn', '+.xn--fiqs8s', '+.xn--fiqz9s', 'www.baidu.com', 'www.taobao.com', 'www.bilibili.com',
      'www.dingtalk.com', 'weixin.qq.com', 'wx.qq.com', 'www.qq.com', 'dns.alidns.com', 'doh.pub',
      'ntp.aliyun.com', 'ntp.tencent.com', 'www.jd.com', 'www.tmall.com', 'www.alipay.com', 'www.zhihu.com',
      'www.douyin.com', 'www.163.com', 'www.weibo.com', '+.gdtimg.com', '+.cnzz.com', '+.snssdk.com'
    ]);
    assert.deepEqual(providers.SKULL_LanIP.payload, [
      '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8',
      '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16',
      '224.0.0.0/4', '240.0.0.0/4', '::1/128', 'fc00::/7', 'fe80::/10', 'ff00::/8'
    ]);
    assert.deepEqual(providers.SKULL_CustomDirect.payload, snapshots['direct.list']);
    assert.deepEqual(providers.SKULL_CustomProxy.payload, snapshots['proxy.list']);
    for (const host of ['+.wise.com', '+.transferwise.com', '+.wise.us', '+.wise.jobs', '+.wi.se', '+.16688.store',
      '+.shanghaidisneyresort.com', 'cn-beijing.maas.qianwenaiapi.com']) {
      assert.ok(providers.SKULL_CustomDirect.payload.includes(host), host);
    }
  });
  test(`${file}: critical proxy suffix and cached-free routing agree with DNS`, () => {
    const out = execute(file, fixture('direct-proxies'));
    const position = out.rules.indexOf('DOMAIN-SUFFIX,today.ai,国外流量');
    assert.ok(position >= 0 && position < out.rules.indexOf('RULE-SET,SKULL_CustomDirect,DIRECT'));
    const cn = out.rules.indexOf('RULE-SET,SKULL_China,DIRECT');
    assert.equal(out.rules[cn - 1], 'RULE-SET,SKULL_Foreign,REJECT');
    assert.ok(cn < out.rules.indexOf('RULE-SET,SKULL_ChinaIP,DIRECT,no-resolve'));
    const policy = expandedPolicy(out);
    const keys = Object.keys(policy);
    assert.ok(keys.includes('+.today.ai') && keys.indexOf('+.today.ai') < keys.indexOf('rule-set:SKULL_CustomDirect'));
    assert.deepEqual(policy['+.today.ai'], policy['rule-set:SKULL_CustomProxy']);
    const providers = out['rule-providers'];
    assert.ok(providers.SKULL_CustomProxy.payload.includes('+.qoder.com'));
    assert.ok(providers.SKULL_CustomDirect.payload.includes('+.antdigital.com'));
    assert.ok(!providers.SKULL_CustomProxy.payload.includes('+.antdigital.com'));
    for (const [name, hosts] of [
      ['OpenAI', ['chatgpt.com', 'sora.com', 'openai.com.cdn.cloudflare.net', 'voice.chatgpt.livekit.cloud']],
      ['Claude', ['claude.ai', 'claude.dev', 'claude.site', 'claudemcpcontent.com']],
      ['Gemini', ['notebooklm.googleapis.com', 'geminiweb-pa.clients.google.com', 'cloudcode-pa.googleapis.com']]
    ]) {
      const {payload} = providers['SKULL_' + name];
      for (const host of hosts) assert.ok(payload.some(pattern => matchesDomain(host, pattern)), host);
      for (const shared of ['other.googleapis.com', 'other.livekit.cloud', 'other.cdn.cloudflare.net']) {
        assert.ok(!payload.some(pattern => matchesDomain(shared, pattern)), shared);
      }
    }
  });
  test(`${file}: domestic AI international endpoints use an independent local route and DNS policy`, () => {
    const out = execute(file, fixture('direct-proxies'));
    assert.deepEqual(out['rule-providers'].SKULL_ChinaAIInternational, {
      type: 'inline', behavior: 'domain', format: 'text', payload: readRuleList('ai-international.list')
    });
    const order = ['RULE-SET,SKULL_Gemini,REJECT', `RULE-SET,SKULL_ChinaAIInternational,${AI_INTERNATIONAL}`,
      'RULE-SET,SKULL_ChinaAIInternational,REJECT', 'DOMAIN-SUFFIX,today.ai,国外流量',
      'RULE-SET,SKULL_IPCheck,全球手动', 'RULE-SET,SKULL_CustomDirect,DIRECT',
      'RULE-SET,SKULL_CustomProxy,国外流量', 'RULE-SET,SKULL_China,DIRECT'];
    let last = -1;
    for (const rule of order) {
      const index = out.rules.indexOf(rule);
      assert.ok(index > last, rule);
      last = index;
    }
    const policy = expandedPolicy(out);
    const keys = Object.keys(policy);
    const key = 'rule-set:SKULL_ChinaAIInternational';
    assert.deepEqual(policy[key], [`https://1.1.1.1/dns-query#${AI_INTERNATIONAL}`, `https://8.8.8.8/dns-query#${AI_INTERNATIONAL}`]);
    assert.ok(keys.indexOf('rule-set:SKULL_Gemini') < keys.indexOf(key));
    assert.ok(keys.indexOf(key) < keys.indexOf('+.today.ai'));
    assert.ok(keys.indexOf(key) < keys.indexOf('rule-set:SKULL_China'));
    assert.ok(!out.dns['fake-ip-filter'].includes(key));
  });
  test(`${file}: IP checks route directly to 全球手动 with no rule download`, () => {
    const out = execute(file, fixture('direct-proxies'));
    assert.deepEqual(out['rule-providers'].SKULL_IPCheck, {
      type: 'inline', behavior: 'domain', format: 'text', payload: readRuleList('ip-check.list')
    });
    const rules = out.rules;
    const position = rules.indexOf('RULE-SET,SKULL_IPCheck,全球手动');
    const ntp = rules.indexOf('DOMAIN-SUFFIX,cn.pool.ntp.org,DIRECT');
    assert.ok(ntp >= 0 && position > ntp);
    assert.equal(rules[position + 1], 'RULE-SET,SKULL_IPCheck,REJECT');
    for (const other of ['SKULL_CustomDirect', 'SKULL_CustomProxy', 'SKULL_China', 'SKULL_Foreign']) {
      assert.ok(rules.findIndex(rule => rule.startsWith(`RULE-SET,${other},`)) > position, other);
    }
    const policy = expandedPolicy(out);
    const key = 'rule-set:SKULL_IPCheck';
    assert.deepEqual(policy[key], ['https://1.1.1.1/dns-query#全球手动', 'https://8.8.8.8/dns-query#全球手动']);
    const keys = Object.keys(policy);
    assert.ok(keys.indexOf(key) > keys.indexOf('+.today.ai'));
    assert.ok(keys.indexOf(key) < keys.indexOf('rule-set:SKULL_CustomDirect'));
    assert.ok(keys.indexOf(key) < keys.indexOf('rule-set:SKULL_China'));
    assert.ok(!out.dns['fake-ip-filter'].includes(key));
  });
  test(`${file}: airport tokens classified once with letter boundaries`, () => {
    // 9 个地区各放一个节点，保证 9 个地区组都存在，再用组自身的 filter 反查分类结果。
    const seed = ['香港01', '澳门01', '台湾01', '新加坡01', '韩国01', '日本01', '美国01', '英国01', '土耳其01']
      .map(name => ({name, type: 'ss'}));
    const c = execute(file, {proxies: seed});
    const groups = c['proxy-groups'].filter(g => /聚合$|^其他地区$/.test(g.name));
    for (const [code, region] of airports) {
      for (const name of [code + ' Premium 01', '线路-' + code.toLowerCase() + '02']) {
        assert.deepEqual(groups.filter(g => matches(g, name)).map(g => g.name), [region + '聚合'], name);
      }
    }
    for (const name of ['SINGLE Premium', 'XSPRESS', 'ATPEZ', 'AGMPZ', 'ANRTZ', 'HNDIRECT', 'KIXAMPLE', 'ACTSPEED', 'FUKUOKA', 'ICNODE', 'TOTALRecall', 'AUTHORity', 'EMAILite']) {
      assert.deepEqual(groups.filter(g => matches(g, name)).map(g => g.name), ['其他地区'], name);
    }
    assert.deepEqual(groups.filter(g => matches(g, 'HKG → NRT 01')).map(g => g.name), ['香港聚合']);
  });
  test(`${file}: relay tags never hijack the node's own region`, () => {
    // 每个地区放一个节点让地区组齐全，再加一个无法归类的节点让「其他地区」存在。
    const seed = ['香港01', '澳门01', '台湾01', '新加坡01', '韩国01', '日本01', '美国01', '英国01', '土耳其01']
      .map(name => ({name, type: 'ss'}));
    const c = execute(file, {proxies: seed});
    const groups = c['proxy-groups'].filter(g => /聚合$|^其他地区$/.test(g.name));
    // 第二个字段是「｜HK｜」这类中转标签：节点仍归自己的地区，不再被香港抢走。
    assert.deepEqual(groups.filter(g => matches(g, '🇯🇵日本01｜HK｜三网优化')).map(g => g.name), ['日本聚合']);
    assert.deepEqual(groups.filter(g => matches(g, '🇺🇸美国01｜HK｜三网优化')).map(g => g.name), ['美国聚合']);
    assert.deepEqual(groups.filter(g => matches(g, '🇲🇴澳门01｜HK｜三网优化×0.5')).map(g => g.name), ['澳门聚合']);
    // 未收录国旗（🇧🇷）即使带 HK 中转标签也只进「其他地区」。
    assert.deepEqual(groups.filter(g => matches(g, '🇧🇷巴西01｜HK｜三网优化')).map(g => g.name), ['其他地区']);
    for (const label of ['🇧🇷 Brazil - South America', '🇨🇦 Canada - North America', 'Mexico - Latin America']) {
      assert.deepEqual(groups.filter(g => matches(g, label)).map(g => g.name), ['其他地区'], label);
    }
    for (const label of ['US01', 'USA', 'United States of America', '🇺🇸 America']) {
      assert.deepEqual(groups.filter(g => matches(g, label)).map(g => g.name), ['美国聚合'], label);
    }
    // 名字里没有分隔符时，仍按名字中的地区标识归类。
    assert.deepEqual(groups.filter(g => matches(g, '线路-hkg02')).map(g => g.name), ['香港聚合']);
  });
  test(`${file}: 全球手动 keeps the subscription order inside a region`, () => {
    const names = ['🇸🇬新加坡双 ISP 82.21.81.227 ①', '🇸🇬新加坡原生 IP 178.94.14.111 ①', '🇭🇰香港02', '🇭🇰香港01'];
    const c = execute(file, {proxies: names.map(name => ({name, type: 'ss'}))});
    const manual = c['proxy-groups'].find(g => g.name === '全球手动');
    assert.deepEqual(manual.proxies, ['🇭🇰香港02', '🇭🇰香港01', names[0], names[1]]);
  });
  test(`${file}: Europe and 其他地区 keep the same country together`, () => {
    // 机场常按线路类型排（三网 / IPv6 / CMIN2 / HK），同国家的节点会被别的国家隔开。
    const names = [
      '🇬🇧英国01｜三网优化', '🇩🇪德国01｜三网优化', '🇬🇧英国01｜HK｜三网优化', '🇩🇪德国01｜HK｜三网优化',
      '🇳🇱荷兰01｜三网优化', '🇧🇷巴西01｜三网优化', '🇹🇷 土耳其01｜三网优化', '🇧🇷巴西01｜HK｜三网优化'
    ];
    const c = execute(file, {proxies: names.map(name => ({name, type: 'ss'}))});
    const manual = c['proxy-groups'].find(g => g.name === '全球手动');
    assert.deepEqual(manual.proxies, [
      '🇩🇪德国01｜三网优化', '🇩🇪德国01｜HK｜三网优化',
      '🇬🇧英国01｜三网优化', '🇬🇧英国01｜HK｜三网优化',
      '🇳🇱荷兰01｜三网优化',
      '🇧🇷巴西01｜三网优化', '🇧🇷巴西01｜HK｜三网优化',
      '🇹🇷 土耳其01｜三网优化'
    ]);
  });
  test(`${file}: information nodes removed without removing real nodes`, () => {
    const real = ['香港01｜不限流量', 'NRT Panel Premium', 'SIN Channel 01', 'TPE Author 02', '美国 USED Premium', '新加坡 TOTAL Premium', '机场专线 SIN 01'];
    const fake = ['USED: 12 GB', 'TOTAL: 100 GB', 'EXPIRE: 2027-01-01', 'EMAIL: support@example.com', 'Panel: https://example.com', 'Channel: @notice', 'Author: someone', '工单：https://example.com', '套餐信息', '套餐到期'];
    const c = execute(file, {proxies: [...real, ...fake].map(name => ({name, type: 'ss'}))});
    const manual = c['proxy-groups'].find(g => g.name === '全球手动');
    for (const name of real) assert.ok(manual.proxies.includes(name), name);
    for (const name of fake) assert.ok(!manual.proxies.includes(name), name);
    const automatic = c['proxy-groups'].find(g => g.name === '自动选择');
    for (const name of real) assert.ok(matches(automatic, name), name);
    for (const name of fake) assert.ok(!matches(automatic, name), name);
  });
  test(`${file}: support, subscription reminders and TG notices excluded on all node sources`, () => {
    const fake = [
      '客服邮箱：support@example.com', '客服邮箱: support@example.com',
      '⚠️节点不通请更新订阅', '节点不通请刷新订阅',
      '💬 TG交流群 | @example', '📣 TG频道 | @example',
      'Telegram 群组：@example', 'tg频道｜@example'
    ];
    const real = ['🇹🇷 土耳其 | 三网优化', '香港01｜不限流量', '香港 TG 专线 01', '美国 Telegram 优化 02', 'NRT Channel Premium', 'ATG频道优化 01'];
    for (const source of ['inline', 'provider', 'mixed']) {
      const input = source === 'inline' ? {} : fixture('provider-only');
      if (source !== 'provider') input.proxies = [...real, ...fake].map(name => ({name, type: 'ss'}));
      const c = execute(file, input);
      const manual = c['proxy-groups'].find(g => g.name === '全球手动');
      if (source !== 'provider') {
        for (const name of real) assert.ok(manual.proxies.includes(name), `${source}: keep ${name}`);
        for (const name of fake) assert.ok(!manual.proxies.includes(name), `${source}: exclude ${name}`);
      } else {
        for (const name of real) assert.ok(matches(manual, name), `${source}: keep ${name}`);
      }
      for (const group of c['proxy-groups'].filter(g => g['exclude-filter'])) {
        for (const name of fake) assert.ok(!matches(group, name), `${source}/${group.name}: exclude ${name}`);
      }
      const automatic = c['proxy-groups'].find(g => g.name === '自动选择');
      for (const name of real) assert.ok(matches(automatic, name), `${source}: keep ${name}`);
      // 其他地区 只在订阅里存在无法归类的节点时出现；provider-only 合成订阅只有 NRT。
      const other = c['proxy-groups'].find(g => g.name === '其他地区');
      if (source === 'provider') assert.equal(other, undefined, `${source}: no unclassified node, no 其他地区`);
      else assert.ok(matches(other, real[0]), 'Turkey route remains selectable');
    }
  });
  test(`${file}: ad blocking is a single optional route with no DNS override`, () => {
    const c = execute(file, fixture('direct-proxies'));
    const provider = c['rule-providers'].SKULL_Ads;
    assert.equal(provider.format, 'mrs');
    assert.equal(provider.behavior, 'domain');
    assert.ok(provider.url.endsWith('/geo/geosite/category-ads-all.mrs'));
    assert.equal(provider.interval, 86400);
    assert.equal(provider.proxy, '国外流量');
    const index = c.rules.indexOf('RULE-SET,SKULL_Ads,广告拦截');
    assert.equal(c.rules[index - 1], 'RULE-SET,SKULL_CustomProxy,REJECT');
    assert.equal(c.rules[index + 1], 'RULE-SET,SKULL_AppleCN,DIRECT');
    assert.deepEqual(c.rules.filter(rule => rule.includes('SKULL_Ads')), ['RULE-SET,SKULL_Ads,广告拦截']);
    assert.doesNotMatch(JSON.stringify(c.dns), /SKULL_Ads|广告拦截/);
  });
  test(`${file}: stale Fake-IP references cannot select the project ad list`, () => {
    const input = fixture('direct-proxies');
    input['rule-providers'] = {legacy: {type: 'inline', behavior: 'domain', format: 'text', payload: ['kept.example']}};
    input.dns = {'fake-ip-filter-mode': 'blacklist', 'fake-ip-filter': ['RULE-SET:SKULL_Ads, legacy', '+.keep.example']};
    const diagnostics = [];
    const c = execute(file, input, {diagnostics});
    const filter = c.dns['fake-ip-filter'];
    assert.deepEqual(filter.filter(value => value.startsWith('rule-set:')), ['rule-set:SKULL_FakeIPFilter', 'rule-set:legacy']);
    assert.ok(filter.includes('+.keep.example'));
    assert.ok(diagnostics.some(message => message.includes('Fake-IP 规则集缺失')));
    assert.ok(c.rules.includes('RULE-SET,SKULL_Ads,广告拦截'));
  });
  test(`${file}: only exact domestic exceptions precede the ad list, including offline`, () => {
    const providers = execute(file, fixture('direct-proxies'))['rule-providers'];
    for (const direct of [readRuleList('direct.list'), providers.SKULL_CustomDirect.payload]) {
      for (const host of ['gdtimg.com', 'cnzz.com', 'snssdk.com', 'i.snssdk.com']) assert.ok(direct.includes(host), host);
      for (const host of ['qzs.gdtimg.com', 'w.cnzz.com', 'z.gds.cnzz.com', 'pangolin.snssdk.com', 'sub.i.snssdk.com']) {
        assert.ok(!direct.some(pattern => matchesDomain(host, pattern)), 'ad exception too broad: ' + host);
        assert.ok(providers.SKULL_China.payload.some(pattern => matchesDomain(host, pattern)), 'domestic fallback: ' + host);
      }
    }
  });
  test(`${file}: rule caches avoid both subscription rule and proxy provider paths`, () => {
    const input = fixture('direct-proxies');
    const path = 'RULESET\\skull\\tmp\\..\\category-ads-all.mrs';
    input['proxy-providers'] = {
      file: {type: 'file', path},
      remote: {type: 'http', url: 'https://nodes.example/list', path: 'ruleset/skull/_category-ads-all.mrs'}
    };
    input['rule-providers'] = {
      inherited: {type: 'file', behavior: 'domain', format: 'mrs', path: './ruleset/skull/__category-ads-all.mrs'}
    };
    const out = execute(file, input);
    assert.equal(out['rule-providers'].SKULL_Ads.path, './ruleset/skull/___category-ads-all.mrs');
    assert.equal(out['proxy-providers'].file.path, path);
    assert.equal(out['proxy-providers'].remote.path, input['proxy-providers'].remote.path);
    assert.deepEqual(out['rule-providers'].inherited, input['rule-providers'].inherited);
  });
  test(`${file}: ad provider and cache collisions preserve the subscription and its references`, () => {
    const input = fixture('direct-proxies');
    const path = './ruleset/skull/category-ads-all.mrs';
    const inherited = {type: 'file', behavior: 'domain', format: 'mrs', path};
    input['rule-providers'] = {SKULL_Ads: inherited};
    input['sub-rules'] = {old: ['RULE-SET,SKULL_Ads,DIRECT']};
    input.dns = {'fake-ip-filter': ['rule-set:SKULL_Ads,__SKULL_RULE__SKULL_Ads']};
    const c = execute(file, input);
    assert.deepEqual(c['rule-providers'].SKULL_Ads, inherited);
    assert.deepEqual(c['sub-rules'].old, ['RULE-SET,SKULL_Ads,DIRECT']);
    assert.ok(c.dns['fake-ip-filter'].includes('rule-set:SKULL_Ads'));
    assert.ok(!c.dns['fake-ip-filter'].includes('rule-set:__SKULL_RULE__SKULL_Ads'));
    assert.ok(c.rules.includes('RULE-SET,__SKULL_RULE__SKULL_Ads,广告拦截'));
    const project = c['rule-providers'].__SKULL_RULE__SKULL_Ads;
    assert.equal(project.path, './ruleset/skull/_category-ads-all.mrs');
    assert.ok(project.url.endsWith('/category-ads-all.mrs'));
  });
  test(`${file}: custom patches preserve LAN and AI priority`, () => {
    const c = execute(file, fixture('direct-proxies'));
    const index = name => c.rules.findIndex(rule => rule.startsWith('RULE-SET,' + name + ','));
    const order = ['SKULL_Lan', 'SKULL_OpenAI', 'SKULL_Claude', 'SKULL_Gemini', 'SKULL_CustomDirect', 'SKULL_CustomProxy', 'SKULL_AppleCN', 'SKULL_Foreign', 'SKULL_China'];
    for (let i = 1; i < order.length; i++) assert.ok(index(order[i]) > index(order[i - 1]), order[i]);
    assert.ok(c.rules.includes('RULE-SET,SKULL_CustomDirect,DIRECT'));
    assert.ok(c.rules.includes('RULE-SET,SKULL_CustomProxy,国外流量'));
    assert.ok(expandedPolicy(c)['rule-set:SKULL_CustomDirect'].every(url => url.endsWith('#DIRECT')));
    assert.ok(expandedPolicy(c)['rule-set:SKULL_CustomProxy'].every(url => url.endsWith('#国外流量')));
    for (const [name, leaf] of [['SKULL_CustomDirect', 'direct.list'], ['SKULL_CustomProxy', 'proxy.list'], ['SKULL_FakeIPFilter', 'fake-ip-filter.list']]) {
      const p = c['rule-providers'][name];
      assert.equal(p.behavior, 'domain'); assert.equal(p.format, 'text');
      assert.equal(p.url, 'https://raw.githubusercontent.com/skullvek/Mihomo-RouteKit/main/rules/' + leaf);
      assert.equal(p.proxy, '国外流量');
      const prefix = name === 'SKULL_FakeIPFilter' ? 'custom-' : 'custom-v2-';
      assert.equal(p.path, './ruleset/skull/' + prefix + leaf);
    }
  });
  test(`${file}: Fake-IP patch keeps static fallback and blacklist inheritance`, () => {
    const input = fixture('direct-proxies');
    input.dns = {'fake-ip-filter': ['+.airport.example', '*.lan', 'rule-set:SKULL_FakeIPFilter']};
    const filter = execute(file, input).dns['fake-ip-filter'];
    for (const value of ['rule-set:SKULL_FakeIPFilter', '+.airport.example', '*.lan', '*.local', '*.localdomain',
      '*.internal', '+.home.arpa', 'localhost.sec.qq.com', 'localhost.weixin.qq.com', 'localhost.work.weixin.qq.com', 'time.*.com', 'time.*.org',
      'ntp.*.org', '+.pool.ntp.org', '+.ntp.org.cn']) assert.ok(filter.includes(value), value);
    assert.equal(filter.filter(x => x === 'rule-set:SKULL_FakeIPFilter').length, 1);
    for (const mode of ['whitelist', 'rule']) {
      input.dns['fake-ip-filter-mode'] = mode;
      const dns = execute(file, input).dns;
      assert.equal(dns['fake-ip-filter-mode'], 'blacklist');
      assert.ok(!dns['fake-ip-filter'].includes('+.airport.example'));
      assert.ok(dns['fake-ip-filter'].includes('rule-set:SKULL_FakeIPFilter'));
    }
  });
  test(`${file}: dialer loop fails closed`, () => {
    const c = execute(file, fixture('dialer-loop'));
    assert.equal(c.proxies[0]['dialer-proxy'], 'REJECT');
  });
  test(`${file}: explicit provider health-check respected`, () => {
    const c = execute(file, fixture('mixed-provider'));
    const health = c['proxy-providers'].airport['health-check'];
    assert.equal(health.enable, false); assert.equal(health.interval, 1200);
    assert.equal(health.url, 'https://example.com/check');
    assert.equal(health['expected-status'], undefined);
  });
  test(`${file}: malformed listener / tunnel / payload shapes never throw`, () => {
    const input = fixture('direct-proxies');
    input.listeners = {in: {type: 'mixed', port: 7890, proxy: 'DIRECT'}};
    input.tunnels = {t: {network: ['tcp'], proxy: 'DIRECT'}};
    input['proxy-providers'] = {p: {type: 'inline', payload: {a: {name: 'x', type: 'ss'}}}};
    assert.doesNotThrow(() => execute(file, input));
  });
  test(`${file}: Europe matches Chinese country and city names`, () => {
    const seed = ['香港01', '澳门01', '台湾01', '新加坡01', '韩国01', '日本01', '美国01', '英国01', '土耳其01']
      .map(name => ({name, type: 'ss'}));
    const c = execute(file, {proxies: seed});
    const groups = c['proxy-groups'].filter(g => /聚合$|^其他地区$/.test(g.name));
    const europe = ['丹麦 哥本哈根 01', '捷克 布拉格', '奥地利 维也纳', '比利时 布鲁塞尔', '葡萄牙 里斯本', '希腊 雅典', '冰岛 雷克雅未克', '卢森堡 01'];
    for (const name of europe) {
      assert.deepEqual(groups.filter(g => matches(g, name)).map(g => g.name), ['欧洲聚合'], name);
    }
    // Countries without any flag / airport-code coverage are a product decision; they stay 其他地区.
    assert.deepEqual(groups.filter(g => matches(g, '匈牙利 布达佩斯')).map(g => g.name), ['其他地区']);
  });
  test(`${file}: region groups follow the subscription`, () => {
    // 只有新加坡节点的机场：只建新加坡聚合，其余地区组与 其他地区 都不出现。
    const sg = execute(file, {proxies: ['🇸🇬 新加坡 原生 01', 'SIN IEPL 02'].map(name => ({name, type: 'ss'}))});
    assert.deepEqual(sg['proxy-groups'].filter(g => /聚合$|^其他地区$/.test(g.name)).map(g => g.name), ['新加坡聚合']);
    assert.ok(sg['proxy-groups'].some(g => g.name === '新加坡自动'), 'hidden auto group follows its aggregate');
    assert.ok(!sg['proxy-groups'].some(g => /^(?:香港|澳门|台湾|韩国|日本|美国|欧洲|其他)/.test(g.name)), 'no empty region groups');
    assert.equal(sg['proxy-groups'].length, 21);
    assert.deepEqual(sg['proxy-groups'].find(g => g.name === AI_INTERNATIONAL).proxies, ['全球手动', '自动选择', '新加坡聚合']);
    references(sg);

    // 只有无法归类的节点（土耳其）：只建 其他地区。
    const tr = execute(file, {proxies: [{name: '🇹🇷 土耳其 01', type: 'ss'}]});
    assert.deepEqual(tr['proxy-groups'].filter(g => /聚合$|^其他地区$/.test(g.name)).map(g => g.name), ['其他地区']);
    references(tr);

    // 远端 provider 的节点名枚举不到：保留全部 9 个地区组，不凭猜测删组。
    const remote = {proxies: [], 'proxy-providers': {airport: {type: 'http', url: 'https://example.com/sub.yaml', path: './providers/airport.yaml'}}};
    const unknown = execute(file, remote);
    assert.equal(unknown['proxy-groups'].filter(g => /聚合$|^其他地区$/.test(g.name)).length, 9);
    assert.equal(unknown['proxy-groups'].length, 37);

    // 旧配置引用了被跳过的地区组：改指 国外流量，不留悬空引用。
    const stale = {
      proxies: [{name: '香港01', type: 'ss'}, {name: '美国01', type: 'ss', 'dialer-proxy': '旧机场组'}],
      'proxy-groups': [{name: '旧机场组', type: 'select', proxies: ['香港聚合', '日本聚合', 'DIRECT']}]
    };
    const out = execute(file, stale);
    assert.deepEqual(out['proxy-groups'].find(g => g.name === '旧机场组').proxies, ['香港聚合', '国外流量', 'DIRECT']);
    references(out);
  });
  test(`${file}: non-object profile is replaced instead of spread`, () => {
    const c = execute(file, {...fixture('direct-proxies'), profile: 'oops'});
    assert.equal(c.profile['store-fake-ip'], true);
    assert.equal(Object.hasOwn(c.profile, '0'), false);
  });
  test(`${file}: malformed inherited DNS entries, provider maps and CVR tun degrade safely`, () => {
    const diagnostics = [];
    const input = fixture('direct-proxies');
    input.dns = {'fake-ip-filter-mode': 'blacklist', 'fake-ip-filter': [{bad: true}, 7, '+.kept.example']};
    const out = execute(file, input, {diagnostics});
    assert.ok(out.dns['fake-ip-filter'].every((value) => typeof value === 'string'));
    assert.ok(out.dns['fake-ip-filter'].includes('+.kept.example'));
    assert.ok(diagnostics.some((message) => message.includes('非字符串')));

    const providerDiagnostics = [];
    const providers = fixture('provider-only');
    providers['proxy-providers'] = [{type: 'inline', payload: [{name: '香港01', type: 'ss'}]}];
    const providerOut = execute(file, providers, {diagnostics: providerDiagnostics});
    assert.deepEqual(providerOut['proxy-providers'], {});
    assert.ok(providerDiagnostics.some((message) => message.includes('不是映射')));
    assert.match(providerDiagnostics.at(-1), /本次共 1 处异常.*逐条原因见上方日志/);
    assert.equal(Object.hasOwn(providerOut, 'proxy-groups'), false);

    if (file === SCRIPTS[0]) {
      const tunDiagnostics = [];
      const tunOut = execute(file, {...fixture('direct-proxies'), tun: 'bad'}, {diagnostics: tunDiagnostics});
      assert.equal(Object.hasOwn(tunOut.tun, '0'), false);
      assert.equal(tunOut.tun.enable, false);
      assert.ok(tunDiagnostics.some((message) => message.includes('不是映射')));
    }
  });
  test(`${file}: provider prefix rename drives region pruning from the final name`, () => {
    const out = execute(file, {'proxy-providers': {p: {
      type: 'inline',
      payload: [{name: '01', type: 'ss'}],
      override: {'additional-prefix': '香港-'}
    }}});
    const groups = out['proxy-groups'].filter((group) => /聚合$|^其他地区$/.test(group.name));
    assert.deepEqual(groups.map((group) => group.name), ['香港聚合']);
    assert.ok(out['proxy-groups'].some((group) => group.name === '香港自动' && group.hidden));
    references(out);
  });
  test(`${file}: dependency roots follow aliased legacy groups in every compatible field`, () => {
    const out = execute(file, {
      proxies: [{name: '日本01', type: 'ss'}],
      ntp: {enable: false, 'dialer-proxy': 'Google'},
      listeners: [{name: 'legacy-listener', type: 'mixed', port: 0, proxy: 'Google'}],
      'rule-providers': {
        legacy: {type: 'http', behavior: 'domain', format: 'mrs',
          url: 'https://rules.example/legacy.mrs', path: './ruleset/legacy.mrs', proxy: 'Google'}
      },
      'proxy-providers': {
        p: {type: 'inline', payload: [{name: '新加坡01', type: 'ss'}], proxy: 'Google'}
      },
      'sub-rules': {legacy: ['DOMAIN,legacy.example,Google', 'MATCH,REJECT']},
      'proxy-groups': [{name: 'Google', type: 'select', proxies: ['日本01']}]
    });
    const alias = out['proxy-groups'].find((group) => group.name.startsWith('__SKULL_DEP__Google') && group.hidden);
    assert.ok(alias);
    assert.equal(out.ntp['dialer-proxy'], alias.name);
    assert.equal(out.listeners[0].proxy, alias.name);
    assert.equal(out['rule-providers'].legacy.proxy, alias.name);
    assert.equal(out['proxy-providers'].p.proxy, alias.name);
    assert.equal(out['sub-rules'].legacy[0], 'DOMAIN,legacy.example,' + alias.name);
    references(out);
  });
  test(`${file}: only the China NTP pool gets a fixed direct route after AI protection`, () => {
    for (const name of ['direct-proxies', 'provider-only', 'mixed-provider']) {
      const c = execute(file, fixture(name));
      const ntp = c.rules.indexOf('DOMAIN-SUFFIX,cn.pool.ntp.org,DIRECT');
      const foreign = c.rules.indexOf('RULE-SET,SKULL_Foreign,国外流量');
      assert.ok(ntp >= 0 && ntp < foreign);
      for (const provider of ['SKULL_OpenAI', 'SKULL_Claude', 'SKULL_Gemini']) {
        const ai = c.rules.findIndex(rule => rule.startsWith('RULE-SET,' + provider + ','));
        assert.ok(ai >= 0 && ai < ntp, provider + ': AI protection must win');
      }
      assert.ok(!c.rules.includes('DOMAIN-SUFFIX,pool.ntp.org,DIRECT'));
      assert.ok(!c.rules.some(rule => rule.includes('DST-PORT,123') && rule.endsWith(',DIRECT')));
      assert.ok(!c.rules.includes('NETWORK,UDP,DIRECT'));
    }
  });
  test(`${file}: China NTP DNS uses domestic DoH while all pools get real IPs`, () => {
    const c = execute(file, fixture('provider-only'));
    const policy = expandedPolicy(c);
    assert.equal(policy['+.pool.ntp.org'], undefined);
    assert.deepEqual(policy['+.cn.pool.ntp.org'], [
      'https://dns.alidns.com/dns-query#DIRECT',
      'https://doh.pub/dns-query#DIRECT'
    ]);
    assert.ok(c.dns['fake-ip-filter'].includes('+.pool.ntp.org'));
    assert.ok(c.dns.nameserver.every(url => url.endsWith('#国外流量')));
  });
}
for (const file of SCRIPTS.slice(1)) {
  test(`${file}: only the inner TCP/443 Cloudflare probe follows 全球手动`, () => {
    const c = execute(file, fixture('provider-only'), {noFromEntries: true});
    const ipCheck = c.rules.indexOf('RULE-SET,SKULL_IPCheck,全球手动');
    assert.deepEqual(c.rules.slice(ipCheck - 2, ipCheck), [
      FLCLASH_TRACE + ',全球手动', FLCLASH_TRACE + ',REJECT'
    ]);
    assert.equal(c.rules[ipCheck - 3], 'DOMAIN-SUFFIX,cn.pool.ntp.org,DIRECT');
    assert.deepEqual(c.rules.filter(rule => rule.includes('cloudflare.com')), [
      FLCLASH_TRACE + ',全球手动', FLCLASH_TRACE + ',REJECT'
    ]);
    assert.ok(!Object.keys(c.dns['nameserver-policy']).some(key => key.includes('cloudflare.com')));
  });
}

test('FlClash: client-owned settings are preserved without inventing defaults', () => {
  const fields = ['tun', 'mode', 'ipv6', 'unified-delay', 'tcp-concurrent', 'find-process-mode'];
  const input = fixture('direct-proxies');
  Object.assign(input, {tun: {enable: false, stack: 'system', 'strict-route': false},
    mode: 'global', ipv6: true, 'unified-delay': false, 'tcp-concurrent': false, 'find-process-mode': 'strict',
    profile: {'store-selected': false, custom: true}});
  const output = execute(SCRIPTS[1], input, {noFromEntries: true});
  for (const key of fields) assert.deepEqual(output[key], input[key], key);
  assert.deepEqual(output.profile, {...input.profile, 'store-fake-ip': true});
  for (const key of fields) delete input[key];
  delete input.profile;
  const clean = execute(SCRIPTS[1], input, {noFromEntries: true});
  for (const key of fields) assert.ok(!Object.hasOwn(clean, key), key);
  assert.ok(!Object.hasOwn(clean.profile, 'store-selected'));
  assert.equal(clean.dns.enable, true);
  assert.ok(!clean.dns.nameserver.some(url => url.startsWith('system')));
  assert.deepEqual(clean.dns['nameserver-policy']['rule-set:SKULL_Lan'], ['system']);
});
test('Clash Verge Rev / FlClash: defaults agree except FlClash inner IP probe routes', () => {
  for (const name of ['direct-proxies', 'provider-only', 'mixed-provider']) {
    const a = execute(SCRIPTS[0], fixture(name));
    const b = execute(SCRIPTS[1], fixture(name), {noFromEntries: true});
    assert.deepEqual(a['proxy-groups'], b['proxy-groups']);
    const flClashOnly = new Set([
      FLCLASH_TRACE + ',全球手动', FLCLASH_TRACE + ',REJECT'
    ]);
    assert.deepEqual(a.rules, b.rules.filter(rule => !flClashOnly.has(rule)));
    const {SKULL_GeminiLocal, SKULL_CoreProxy, SKULL_NtpLocal, ...sharedProviders} = a['rule-providers'];
    assert.deepEqual(sharedProviders, b['rule-providers']);
    assert.deepEqual(SKULL_GeminiLocal.payload, a.rules.filter(rule => rule.startsWith('DOMAIN-SUFFIX,') &&
      rule.endsWith(',Gemini / NotebookLM')).map(rule => '+.' + rule.split(',')[1]));
    assert.deepEqual(SKULL_CoreProxy.payload, ['+.today.ai']);
    assert.deepEqual(SKULL_NtpLocal.payload, ['+.cn.pool.ntp.org']);
    assert.ok(Object.keys(b.dns['nameserver-policy']).every(key => key.startsWith('rule-set:') || key.startsWith('+.')));
    const desktop = expandedPolicy(a);
    const sharedPolicy = b.dns['nameserver-policy'];
    assert.deepEqual(desktop, sharedPolicy);
    assert.deepEqual(Object.keys(desktop), Object.keys(sharedPolicy));
    assert.deepEqual(a.dns['fake-ip-filter'], b.dns['fake-ip-filter']);
  }
});
test('the two maintained script artifacts match the README versions and download links', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const {ROOT} = require('./helpers');
  const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
  const readme = read('README.md');
  assert.deepEqual(fs.readdirSync(ROOT).filter(name => name.endsWith('-mihomoScript.js')).sort(), [...SCRIPTS].sort());
  const rawScripts = [...readme.matchAll(/^https:\/\/raw\.githubusercontent\.com\/skullvek\/Mihomo-RouteKit\/main\/([^\s]+-mihomoScript\.js)\s*$/gm)].map(match => match[1]);
  assert.deepEqual(rawScripts, SCRIPTS);
  const version = read(SCRIPTS[0]).match(/^\/\/ Version: (\d{4}\.\d{2}\.\d{2}-r\d+)$/m)?.[1];
  assert.ok(version);
  for (const script of SCRIPTS) {
    assert.ok(read(script).split(/\r?\n/).includes('// Version: ' + version), script);
    const row = readme.split(/\r?\n/).find(line => line.includes('| [`' + script + '`]'));
    assert.ok(row?.includes('`' + version + '`'), script);
  }
  assert.ok(readme.includes('两份脚本顶部版本标识当前统一为 `' + version + '`'));
});
test('platform TUN ownership preserved', () => {
  const input = fixture('direct-proxies');
  input.tun = {enable: false, stack: 'system', 'auto-route': false};
  assert.deepEqual(execute(SCRIPTS[1], input).tun, input.tun);
  const tun = execute(SCRIPTS[0], input).tun;
  assert.equal(tun.enable, false); assert.equal(tun.stack, 'system'); assert.equal(tun['auto-route'], false);
});

test('self-maintained rule files match their domain/text provider declarations', () => {
  const config = execute(SCRIPTS[0], fixture('direct-proxies'));
  const lists = {};
  for (const [name, p] of Object.entries(config['rule-providers'])) {
    if (!p.url?.startsWith('https://raw.githubusercontent.com/skullvek/Mihomo-RouteKit/main/rules/')) continue;
    const leaf = new URL(p.url).pathname.split('/main/rules/')[1];
    assert.ok(leaf && !leaf.includes('/'));
    const rules = readRuleList(leaf);
    assert.equal(new Set(rules).size, rules.length, name + ': duplicate domains');
    for (const domain of rules) {
      // Deliberately restrict manual lists to exact names / apex-and-subdomain suffixes.
      // Classical DOMAIN-SUFFIX rows, schemes, IPs, bare TLDs and broad wildcards are mistakes here.
      const value = domain.replace(/^\+\./, '');
      assert.ok(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(value), `${name}: invalid domain ${domain}`);
      assert.ok(value.length <= 253 && value.split('.').every(label => label.length <= 63));
    }
    lists[name] = rules;
  }
  assert.deepEqual(Object.keys(lists).sort(), ['SKULL_CustomDirect', 'SKULL_CustomProxy', 'SKULL_FakeIPFilter']);
  const base = value => value.replace(/^\+\./, '');
  // Each HTTP provider can refresh while the other still uses its offline snapshot.
  const directRules = new Set([...lists.SKULL_CustomDirect, ...snapshots['direct.list']]);
  const proxyRules = new Set([...lists.SKULL_CustomProxy, ...snapshots['proxy.list']]);
  for (const direct of directRules) {
    for (const proxy of proxyRules) {
      const conflict = matchesDomain(base(direct), proxy) || matchesDomain(base(proxy), direct);
      assert.ok(!conflict, 'conflicting direct/proxy patches: ' + direct + ' / ' + proxy);
    }
  }
});

test('IP check list covers public IP hosts without capturing shared parents or comparison probes', () => {
  const domains = readRuleList('ip-check.list');
  const unique = new Set(domains);
  assert.deepEqual(domains, [...unique].sort(), 'keep the list sorted and unique');
  for (const domain of domains) {
    assert.match(domain, /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, domain);
    assert.ok(domain.length <= 253, domain);
  }
  for (const host of ['ping0.cc', 'my.ippure.com', 'api-ipv6.ip.sb', '6.ipcheck.ing', 'ip.skk.moe',
    'www.ip138.com', 'myip.ipip.net', 'ip.tool.chinaz.com', 'ipinfo.io', 'api64.ipify.org',
    'checkip.amazonaws.com', 'browserleaks.com', 'ipv4.ipleak.net']) assert.ok(unique.has(host), host);
  for (const host of ['ip.net.coffee', '2026.ip138.com', 'my.ip.cn', 'myip.ipip.net']) {
    assert.ok(unique.has(host), 'IP.NET.COFFEE homepage or IP echo: ' + host);
  }
  // The app cards can fall back to any of these dedicated services, not just their first source.
  for (const host of ['api.country.is', 'api.ip.sb', 'api.ipapi.is', 'api.ipquery.io', 'api.myip.com',
    'get.geojs.io', 'ident.me', 'ip-api.com', 'ip.api.skk.moe', 'ipapi.co', 'ipinfo.io', 'ipwho.is']) {
    assert.ok(unique.has(host), 'built-in IP detection host: ' + host);
  }
  for (const host of ['amazonaws.com', 'akamai.com', 'cloudflare.com', 'www.cloudflare.com', 'cloudflare-dns.com',
    'chinaz.com', 'tool.chinaz.com', 'ipip.net', 'geo.ipify.org', 'ip111.cn', 'us.ip111.cn', 'sspanel.net', 'ip233.cn',
    'net.coffee', 'card.net.coffee', 'dns-detect.alicdn.com', 'necaptcha.nosdn.127.net',
    'ptest-1.ipcheck.ing', 'probe.ipleak.net', 'stun.l.google.com']) assert.ok(!unique.has(host), host);
});

test('domestic AI international list covers verified endpoints without taking over domestic editions or shared parents', () => {
  const domains = readRuleList('ai-international.list');
  const unique = new Set(domains);
  assert.deepEqual(domains, [...unique].sort(), 'keep exact hosts sorted and unique');
  for (const domain of domains) {
    assert.match(domain, /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, domain);
    assert.ok(domain.length <= 253, domain);
  }
  for (const host of ['www.workbuddy.ai', 'www.codebuddy.ai', 'code.minimax.io', 'platform.minimax.io', 'api.minimax.io',
    'api-us.minimax.io', 'api-uw.minimax.io', 'account.minimax.io', 'agent.minimax.io', 'minimax.io', 'www.minimax.io',
    'design.minimax.io', 'api1.qoder.sh', 'chat.qwen.ai', 'api.z.ai', 'api.moonshot.ai', 'coding-intl.dashscope.aliyuncs.com',
    'ap-southeast-1.maas.qianwenaiapi.com', 'us-east-1.maas.qianwenaiapi.com',
    'api.coze.com', 'www.trae.ai']) assert.ok(unique.has(host), host);
  for (const host of ['workbuddy.cn', 'copilot.tencent.com', 'code.minimaxi.com', 'api.minimaxi.com', 'api.minimax.chat',
    'account.minimax.cn', 'agent.minimax.cn', 'agent.minimaxi.com', 'filecdn.minimax.chat', 'file.cdn.minimax.io',
    'qoder.cn', 'api.moonshot.cn', 'www.kimi.com', 'open.bigmodel.cn', 'zchat.z.ai', 'chatglm.cn', 'trae.cn', 'www.coze.cn',
    'aliyuncs.com', 'dashscope.aliyuncs.com', 'coding.dashscope.aliyuncs.com', 'mchost.guru', 'trae-api-cn.mchost.guru',
    'byteintlapi.com', 'tencent.com', 'tencentcloud.com', 'qwencloudapi.com', 'cn-beijing.maas.qwencloudapi.com',
    'qianwenaiapi.com', 'maas.qianwenaiapi.com', 'cn-beijing.maas.qianwenaiapi.com', 'token-plan.maas.qianwenaiapi.com',
    'cn-hongkong.maas.qwencloudapi.com', 'today.ai', 'chatgpt.com', 'claude.ai', 'api.ipify.org']) {
    assert.ok(!unique.has(host), host);
  }
});

test('international patches cover overseas services without capturing domestic siblings or shared parents', () => {
  const matchesHost = (host, entries) => entries.some(pattern => matchesDomain(host, pattern));
  const proxy = readRuleList('proxy.list');
  const direct = readRuleList('direct.list');
  const overseas = [
    'www.workbuddy.ai', 'www.codebuddy.ai', 'qoder.com', 'api1.qoder.sh',
    'chat.qwen.ai', 'chat.qwenlm.ai', 'qwenlm.io', 'chat.z.ai', 'api.z.ai',
    'api.minimax.io', 'api.moonshot.ai', 'solo.trae.ai', 'traeapi.us',
    'trae-api-sg.mchost.guru', 'www.coze.com', 'cozecdn.com',
    'www.larksuite.com', 'open.larksuite.com', 'larksuitecdn.com', 'larkoffice.com',
    'www.wps.com', 'www.wpsoffice.com', 'voovmeeting.com', 'app.klingai.com',
    'wetv.vip', 'iq.com', 'www.bilibili.tv', 'joox.com',
    'video.tiktokrow-cdn.com', 'pikpakdrive.com', 'pikpak.me',
    'www.alibabacloud.com', 'ecs.console.alibabacloud.com', 'console.tencentcloud.com',
    'ap-southeast-1.maas.qianwenaiapi.com', 'us-east-1.maas.qianwenaiapi.com',
    'ecs.eu-central-1.aliyuncs.com', 'kms.ap-southeast-1.aliyuncs.com', 'kms.cn-hongkong.aliyuncs.com',
    'bucket.oss-ap-southeast-1.aliyuncs.com', 'bucket.cn-hongkong.oss.aliyuncs.com',
    'bucket.cos.eu-frankfurt.tencentcos.cn', 'cos.ap-singapore.myqcloud.com',
    'console-intl.huaweicloud.com', 'ecs.ap-southeast-3.myhuaweicloud.com', 'bucket.obs.la-south-2.myhuaweicloud.com',
    'bcc.hkg.baidubce.com', 'cfs.hkg.baidubce.com',
    'wetv.qq.com', 'www.aliexpress.com', 'www.trip.com', 'cdn.ibytedtos.com', 'global.market.xiaomi.com',
    'dashscope-intl.aliyuncs.com', 'dashscope-us.aliyuncs.com',
    'llm-example.ap-southeast-1.maas.aliyuncs.com',
    'llm-example.ap-northeast-1.maas.aliyuncs.com'
  ];
  for (const host of overseas) {
    assert.ok(matchesHost(host, proxy), host + ': overseas exception missing');
    assert.ok(!matchesHost(host, direct), host + ': earlier direct patch must not win');
  }
  const unpatched = [
    'workbuddy.cn', 'copilot.tencent.com', 'qoder.cn', 'trae.com.cn', 'coze.cn',
    'chatglm.cn', 'open.bigmodel.cn', 'api.minimaxi.com', 'api.minimax.chat',
    'api.moonshot.cn', 'www.kimi.com', 'www.wps.cn',
    'mchost.guru', 'unrelated.mchost.guru', 'aliyuncs.com', 'oss-cn-beijing.aliyuncs.com',
    'dashscope.aliyuncs.com', 'llm-example.cn-beijing.maas.aliyuncs.com',
    'tencentcloudapi.com', 'cvm.tencentcloudapi.com', 'cloud.tencent.com',
    'bucket.oss-cn-hangzhou.aliyuncs.com', 'cos.ap-guangzhou.myqcloud.com', 'bucket.cos.ap-beijing.tencentcos.cn',
    'ecs.cn-north-4.myhuaweicloud.com', 'bucket.obs.cn-east-3.myhuaweicloud.com', 'bcc.bj.baidubce.com',
    'bucket.cos.ap-singapore.myqcloud.com.example', 'other.ecs.eu-central-1.aliyuncs.com',
    'evilworkbuddy.ai', 'workbuddy.ai.example.com',
    'not-ap-southeast-1.maas.aliyuncs.com', 'dashscope-intl.aliyuncs.com.example.com',
    'sub.trae-api-sg.mchost.guru'
  ];
  for (const host of unpatched) assert.ok(!matchesHost(host, proxy), host + ': exception too broad');
  for (const host of ['1drv.ms', 'www.oracle.com']) {
    assert.ok(matchesHost(host, proxy) && !matchesHost(host, direct), host);
  }
  const mustBeDirect = ['shanghaidisneyresort.com', 'wise.com', 'api.wise.com', 'transferwise.com', 'wise.us', 'wise.jobs', 'wi.se',
    'antdigital.com', 'www.antdigital.com', 'cn.alibabacloud.com', 'account-cn.alibabacloud.com',
    'www.google.cn', 'fonts.gstatic.cn', 'registry.cnpmjs.org', 'ntp.aliyun.com', 'ntp.tencent.com',
    'qianwenaiapi.com', 'cn-beijing.maas.qianwenaiapi.com', 'maas.qianwenaiapi.com', 'token-plan.maas.qianwenaiapi.com'];
  for (const host of mustBeDirect) {
    assert.ok(matchesHost(host, direct), host + ': direct exception must bypass the proxy');
    assert.ok(!matchesHost(host, proxy), host + ': direct exception must not be captured by the proxy patch');
  }
});

test('self-maintained patches never cover shared infrastructure parents', () => {
  const sharedParents = [
    'mchost.guru', 'aliyuncs.com', 'tencentcloudapi.com', 'cloudfront.net', 'amazonaws.com',
    'myqcloud.com', 'tencentcos.cn', 'oss.aliyuncs.com', 'maas.aliyuncs.com', 'akamaized.net',
    'huaweicloud.com', 'myhuaweicloud.com', 'baidubce.com', 'bcebos.com',
    'googleapis.com', 'googleusercontent.com', 'gstatic.com', 'cloudflare.com', 'jsdelivr.net',
    'fastly.net', 'github.com', 'githubusercontent.com', 'apple.com', 'icloud.com',
    'microsoft.com', 'tencent.com', 'qq.com', 'baidu.com', 'bilibili.com', 'taobao.com', 'jd.com'
  ];
  for (const leaf of ['proxy.list', 'direct.list']) {
    for (const entry of new Set([...readRuleList(leaf), ...snapshots[leaf]])) {
      for (const parent of sharedParents) {
        assert.ok(!matchesDomain(parent, entry), `${leaf}: ${entry} must not cover shared parent ${parent}`);
      }
    }
  }
});
test('synthetic fixtures use documentation addresses and no proxy credentials', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const {ROOT} = require('./helpers');
  const files = fs.readdirSync(path.join(ROOT, 'tests/fixtures')).filter((name) => name.endsWith('.json'));
  assert.equal(files.length, 5);
  const visit = (value) => {
    if (typeof value === 'string') {
      assert.ok(!/^(?:ss|ssr|vmess|trojan|vless|hysteria2?):\/\//i.test(value), value);
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if ((value.type === 'ss' || value.type === 'ssr') && 'server' in value) {
      assert.match(value.server, /^192\.0\.2\./, 'fixture server must use documentation IPs');
    }
    if ('password' in value) assert.equal(value.password, 'test');
    Object.values(value).forEach(visit);
  };
  for (const name of files) visit(JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures', name), 'utf8')));
});
