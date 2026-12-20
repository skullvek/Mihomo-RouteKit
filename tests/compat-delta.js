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
function expectedCompat(output, file) {
  if (!output || typeof output !== 'object') return output;
  alignPseudoPattern(output);
  alignAiInternationalPayload(output);
  alignProxyFallbackPayload(output);
  if (!output.rules?.includes('RULE-SET,SKULL_CustomProxy,国外流量')) return output;
  const index = output.rules.indexOf('RULE-SET,SKULL_OpenAI,ChatGPT');
  assert.equal(output.rules[index - 1], 'DOMAIN-SUFFIX,generativelanguage.googleapis.com,REJECT');
  output.rules.splice(index, 0, ...additions.flatMap(host => [
    `DOMAIN-SUFFIX,${host},Gemini / NotebookLM`, `DOMAIN-SUFFIX,${host},REJECT`
  ]));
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
      ['SKULL_CoreProxy', inline(['+.today.ai'])]] : [entry]));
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
    ['RULE-set:SKULL_IPCheck', 'rule-set:SKULL_IPCheck'],
    ['RULe-SET:SKULL_CustomDirect', 'rule-set:SKULL_CustomDirect'],
    ['RULe-SEt:SKULL_CustomProxy', 'rule-set:SKULL_CustomProxy']
  ];
  const expected = {};
  for (const [key, old] of tiers) {
    expected[key] = old ? remaining[old] : servers;
    assert.ok(expected[key], key);
    if (old) delete remaining[old];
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
