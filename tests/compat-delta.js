'use strict';
// Only rewrite reviewed differences in historical output, never candidate output.
const assert = require('node:assert/strict');
const {SCRIPTS} = require('./helpers');

const additions = ['gemini.google.com', 'gemini.google'];
const gemini = ['notebooklm.google', 'notebooklm.google.com', 'aistudio.google.com',
  'ai.google.dev', 'generativelanguage.googleapis.com', ...additions].map(host => '+.' + host);
const inline = payload => ({type: 'inline', behavior: 'domain', format: 'text', payload});
const generatedGroups = new Set([
  '全球手动', '自动选择', '国外流量', '漏网之鱼', 'ChatGPT', 'Claude',
  'Gemini / NotebookLM', '国产 AI 国际版', 'Google', 'GitHub', 'Microsoft', 'Apple',
  'Telegram', 'WhatsApp', 'X', 'YouTube', '流媒体', '游戏平台',
  '香港聚合', '香港自动', '澳门聚合', '澳门自动', '台湾聚合', '台湾自动',
  '新加坡聚合', '新加坡自动', '韩国聚合', '韩国自动', '日本聚合', '日本自动',
  '美国聚合', '美国自动', '欧洲聚合', '欧洲自动', '其他地区', '其他自动'
]);

// Reviewed behavior delta: 套餐信息 is now filtered as a pseudo node in all groups.
const LEGACY_PSEUDO = '套餐(?:到期|剩余|[:：])';
const CURRENT_PSEUDO = '套餐(?:到期|剩余|信息|[:：])';
function alignPseudoPattern(output) {
  for (const group of output['proxy-groups'] || []) {
    if (typeof group['exclude-filter'] === 'string') {
      group['exclude-filter'] = group['exclude-filter'].split(LEGACY_PSEUDO).join(CURRENT_PSEUDO);
    }
  }
  return output;
}
// Reviewed behavior delta: MiniMax international entry points added to the built-in list.
const aiInternationalAdditions = ['api-us.minimax.io', 'api-uw.minimax.io', 'design.minimax.io', 'minimax.io', 'www.minimax.io'];
function alignAiInternationalPayload(output) {
  const provider = output['rule-providers']?.SKULL_ChinaAIInternational;
  if (!provider || !Array.isArray(provider.payload)) return output;
  const missing = aiInternationalAdditions.filter(host => !provider.payload.includes(host));
  if (missing.length) {
    assert.deepEqual(missing, aiInternationalAdditions, 'historical payload must contain none or all reviewed additions');
    provider.payload = [...provider.payload, ...missing].sort();
  }
  return output;
}
// Reviewed behavior delta: antdigital.com added to the built-in proxy patch snapshot.
const proxyFallbackAdditions = ['+.antdigital.com'];
function alignProxyFallbackPayload(output) {
  const provider = output['rule-providers']?.SKULL_CustomProxy;
  if (!provider || !Array.isArray(provider.payload)) return output;
  const missing = proxyFallbackAdditions.filter(domain => !provider.payload.includes(domain));
  if (missing.length) {
    assert.deepEqual(missing, proxyFallbackAdditions, 'historical payload must contain none or all reviewed additions');
    provider.payload = [...provider.payload, ...missing];
  }
  return output;
}
// Reviewed behavior delta: offline fallbacks, LAN IP precedence, NTP parity, Fake-IP additions and service UDP guards.
const CHINA_FALLBACK = ['+.cn', '+.xn--fiqs8s'];
const LAN_IP_FALLBACK = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8',
  '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16',
  '224.0.0.0/4', '240.0.0.0/4', '::1/128', 'fc00::/7', 'fe80::/10', 'ff00::/8'
];
const NEW_GUARDED_CONDITIONS = new Set([
  'PROCESS-NAME,WhatsApp.exe', 'PROCESS-NAME,WhatsApp',
  'RULE-SET,SKULL_Steam', 'RULE-SET,SKULL_Epic', 'RULE-SET,SKULL_BattleNet',
  'RULE-SET,SKULL_EA', 'RULE-SET,SKULL_Ubisoft', 'RULE-SET,SKULL_Riot', 'RULE-SET,SKULL_Xbox',
  'RULE-SET,SKULL_YouTube', 'RULE-SET,SKULL_Google', 'RULE-SET,SKULL_GitHub',
  'RULE-SET,SKULL_Microsoft', 'RULE-SET,SKULL_Apple', 'RULE-SET,SKULL_Telegram',
  'RULE-SET,SKULL_WhatsApp', 'RULE-SET,SKULL_X', 'RULE-SET,SKULL_Netflix',
  'RULE-SET,SKULL_Disney', 'RULE-SET,SKULL_PrimeVideo', 'RULE-SET,SKULL_HBO',
  'RULE-SET,SKULL_Spotify', 'RULE-SET,SKULL_TikTok',
  'RULE-SET,SKULL_GoogleIP', 'RULE-SET,SKULL_TelegramIP', 'RULE-SET,SKULL_XIP',
  'RULE-SET,SKULL_NetflixIP', 'RULE-SET,SKULL_MetaIP'
]);
const OLD_FAKE_IP_TAIL = [
  '*.lan', '*.local', 'localhost.ptlogin2.qq.com', 'time.*.com', 'time.*.gov',
  'time.*.edu.cn', 'ntp.*.com', '+.pool.ntp.org', '+.msftconnecttest.com', '+.msftncsi.com'
];
const NEW_FAKE_IP_TAIL = [
  '*.lan', '*.local', '*.localdomain', '+.home.arpa',
  'localhost.ptlogin2.qq.com', 'localhost.sec.qq.com', 'localhost.work.weixin.qq.com',
  'time.*.com', 'time.*.org', 'time.*.gov', 'time.*.edu.cn',
  'ntp.*.com', 'ntp.*.org', '+.pool.ntp.org', '+.ntp.org.cn',
  '+.msftconnecttest.com', '+.msftncsi.com'
];
function withFallback(provider, payload) {
  if (!provider || provider.payload) return provider;
  const {type, behavior, format, path, url, interval, proxy, 'size-limit': sizeLimit} = provider;
  return {type, behavior, format, path, url, payload, interval, proxy, 'size-limit': sizeLimit};
}
function expectedCompat(output, file) {
  if (!output || typeof output !== 'object') return output;
  alignPseudoPattern(output);
  alignAiInternationalPayload(output);
  alignProxyFallbackPayload(output);
  if (!output.rules?.includes('RULE-SET,SKULL_CustomProxy,国外流量')) return output;
  output['rule-providers'].SKULL_China = withFallback(output['rule-providers'].SKULL_China, CHINA_FALLBACK);
  output['rule-providers'].SKULL_LanIP = withFallback(output['rule-providers'].SKULL_LanIP, LAN_IP_FALLBACK);
  const index = output.rules.indexOf('RULE-SET,SKULL_OpenAI,ChatGPT');
  assert.equal(output.rules[index - 1], 'DOMAIN-SUFFIX,generativelanguage.googleapis.com,REJECT');
  output.rules.splice(index, 0, ...additions.flatMap(host => [
    `DOMAIN-SUFFIX,${host},Gemini / NotebookLM`, `DOMAIN-SUFFIX,${host},REJECT`
  ]));
  const lanIpRule = 'RULE-SET,SKULL_LanIP,DIRECT,no-resolve';
  const lanIpIndex = output.rules.indexOf(lanIpRule);
  assert.ok(lanIpIndex > 1 && output.rules[0] === 'RULE-SET,SKULL_Lan,DIRECT');
  output.rules.splice(lanIpIndex, 1);
  output.rules.splice(1, 0, lanIpRule);
  if (file === SCRIPTS[0]) {
    const ipCheckIndex = output.rules.indexOf('RULE-SET,SKULL_IPCheck,全球手动');
    assert.ok(ipCheckIndex > 0);
    output.rules.splice(ipCheckIndex, 0,
      'DOMAIN-SUFFIX,pool.ntp.org,DIRECT',
      'AND,((NETWORK,UDP),(DST-PORT,123)),DIRECT'
    );
  }
  let newGuards = 0;
  output.rules = output.rules.flatMap(rule => {
    const noResolve = rule.endsWith(',no-resolve');
    const withoutParams = noResolve ? rule.slice(0, -',no-resolve'.length) : rule;
    const comma = withoutParams.lastIndexOf(',');
    if (comma < 0) return [rule];
    const condition = withoutParams.slice(0, comma);
    if (!NEW_GUARDED_CONDITIONS.has(condition)) return [rule];
    newGuards += 1;
    return [rule, `${condition},REJECT${noResolve ? ',no-resolve' : ''}`];
  });
  assert.equal(newGuards, NEW_GUARDED_CONDITIONS.size, 'expected exact count of newly guarded rules');
  const fakeIp = output.dns['fake-ip-filter'];
  assert.deepEqual(fakeIp.slice(-OLD_FAKE_IP_TAIL.length), OLD_FAKE_IP_TAIL);
  output.dns['fake-ip-filter'] = [...new Set([...fakeIp.slice(0, -OLD_FAKE_IP_TAIL.length), ...NEW_FAKE_IP_TAIL])];
  for (const group of output['proxy-groups']) {
    if (generatedGroups.has(group.name) && group['exclude-type'] === 'Direct|Pass|Compatible') {
      group['exclude-type'] = 'Direct|Pass|Compatible|Reject|RejectDrop|PassRule|Dns|Rematch';
    }
  }
  const policy = output.dns['nameserver-policy'];
  const servers = policy['rule-set:SKULL_Gemini'];
  const after = '+.generativelanguage.googleapis.com';
  assert.deepEqual(policy[after], servers);
  if (file === SCRIPTS[1]) {
    output.dns['nameserver-policy'] = Object.fromEntries(Object.entries(policy).flatMap(entry =>
      entry[0] === after ? [entry, ...additions.map(host => ['+.' + host, servers])] : [entry]));
    return output;
  }
  output['rule-providers'] = Object.fromEntries(Object.entries(output['rule-providers']).flatMap(entry =>
    entry[0] === 'SKULL_Gemini' ? [entry, ['SKULL_GeminiLocal', inline(gemini)],
      ['SKULL_CoreProxy', inline(['+.today.ai'])], ['SKULL_NtpLocal', inline(['+.pool.ntp.org'])]] : [entry]));
  const remaining = {...policy};
  for (const key of gemini.slice(0, -additions.length)) {
    assert.deepEqual(remaining[key], servers);
    delete remaining[key];
  }
  const tiers = [
    ['RULE-SET:SKULL_Lan', 'rule-set:SKULL_Lan'],
    ['RULE-SEt:SKULL_GeminiLocal', null],
    ['RULE-SeT:SKULL_OpenAI', 'rule-set:SKULL_OpenAI'],
    ['RULE-Set:SKULL_Claude', 'rule-set:SKULL_Claude'],
    ['RULE-sET:SKULL_Gemini', 'rule-set:SKULL_Gemini'],
    ['RULE-sEt:SKULL_ChinaAIInternational', 'rule-set:SKULL_ChinaAIInternational'],
    ['RULE-seT:SKULL_CoreProxy', '+.today.ai'],
    ['RULE-set:SKULL_NtpLocal', 'ntp'],
    ['RULe-SET:SKULL_IPCheck', 'rule-set:SKULL_IPCheck'],
    ['RULe-SEt:SKULL_CustomDirect', 'rule-set:SKULL_CustomDirect'],
    ['RULe-SeT:SKULL_CustomProxy', 'rule-set:SKULL_CustomProxy']
  ];
  const expected = {};
  for (const [key, old] of tiers) {
    expected[key] = old === 'ntp' ? [...remaining['rule-set:SKULL_China']] : old ? remaining[old] : servers;
    assert.ok(expected[key], key);
    if (old && old !== 'ntp') delete remaining[old];
  }
  output.dns['nameserver-policy'] = {...expected, ...remaining};
  return output;
}

function expectedDiagnostics(messages) {
  const oldWarning = '[SKULL] provider 显式关闭了健康检查（health-check.enable=false），已保留原设置；若该 provider 的节点在自动测速组中始终无延迟数据，请检查此项';
  const newWarning = '[SKULL] provider 显式关闭了健康检查（health-check.enable=false），已保留原设置；自动测速组仍可能按组 URL 探测这些节点';
  const result = messages.map(message => message === oldWarning ? newWarning : message);
  // Only the homogeneous dialer stress fixtures may collapse their old messages.
  if (result.length <= 65) return result;
  const count = result.length - 1;
  assert.ok(count === 1000 || count === 10000);
  assert.equal(result.at(-1), `[SKULL] 本次共 ${count} 处异常已按降级策略处理，逐条原因见上方日志`);
  for (const line of result.slice(0, -1)) assert.match(line, /^\[SKULL\] 节点「.+」经「自动选择」形成循环，已将 dialer-proxy 替换为 REJECT$/);
  return [...result.slice(0, 8), `[SKULL] 本次共 ${count} 处异常已按降级策略处理，已省略 ${count - 8} 条日志；分类：拨号循环 ${count}`];
}
module.exports = {expectedCompat, expectedDiagnostics};
