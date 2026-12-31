'use strict';
// Candidate-only contracts shared by Node, QuickJS and the isolated Mihomo checks.
const {node} = require('./repair-cases');
const loop = '127.0.0.1:0,127.0.0.1:9';
const objectTunnel = {network: ['udp'], address: '127.0.0.1:0', target: '127.0.0.1:9', proxy: 'DIRECT'};
module.exports = [
  {
    label: 'regions-after-static-dedup',
    input: {proxies: [{name: '日本01', type: 'direct'}, node('日本01'), node('香港01'), {name: '香港01', type: 'direct'}]},
    regions: ['香港聚合'], absentGroups: ['日本自动'], diagnostic: '重复节点名',
    members: {全球手动: ['香港01'], 自动选择: ['香港01'], 香港自动: ['香港01']}
  },
  {
    label: 'continent-and-us',
    input: {proxies: [node('Brazil - South America'), node('United States 01'), node('Canada - North America')]},
    regions: ['美国聚合', '其他地区'],
    members: {美国自动: ['United States 01'], 其他自动: ['Brazil - South America', 'Canada - North America'],
      全球手动: ['United States 01', 'Brazil - South America', 'Canada - North America']}
  },
  {
    label: 'continent-only-provider',
    input: {'proxy-providers': {p: {type: 'inline', payload: [node('Mexico - Latin America｜US')]}}},
    regions: ['其他地区'], members: {其他自动: ['Mexico - Latin America｜US']}
  },
  {
    label: 'active-static-fallback-dialer',
    input: {proxies: [node('JP01', {'dialer-proxy': 'empty'}), node('HK01', {'dialer-proxy': 'active'})],
      'proxy-groups': [
        {name: 'empty', type: 'select', proxies: ['DIRECT'], 'exclude-filter': '^DIRECT$', 'empty-fallback': 'JP01'},
        {name: 'active', type: 'select', proxies: ['DIRECT'], 'empty-fallback': 'HK01'}
      ]},
    dialers: {JP01: 'REJECT', HK01: 'active'}, members: {empty: ['JP01'], active: ['DIRECT']}
  },
  {
    label: 'stale-filter-references',
    input: {proxies: [node('JP01')], dns: {
      'fake-ip-filter': ['rule-set:absent', 'rule-set:SKULL_LanIP', 'rule-set:SKULL_Ads', '+.keep.example']
    }}
  },
  {
    label: 'ad-group-exclusion-after-alias',
    input: {
      proxies: [node('日本01', {'dialer-proxy': '业务组'}), node('香港01'), node('__SKULL_DEP__广告拦截')],
      'proxy-groups': [
        {name: '广告拦截', type: 'select', proxies: ['日本01']},
        {name: '业务组', type: 'select', proxies: ['广告拦截', '香港01', 'DIRECT'], 'exclude-filter': '^广告拦截$`^DIRECT$'}
      ]
    },
    // The excluded alias must not turn the valid dialer into a cycle.
    dialers: {日本01: '业务组'}, hiddenGroups: ['___SKULL_DEP__广告拦截'],
    rawMembers: {业务组: ['___SKULL_DEP__广告拦截', '香港01', 'DIRECT']},
    members: {业务组: ['香港01'], 广告拦截: ['REJECT', 'PASS']}
  },
  {
    label: 'ad-node-exclusion-after-alias',
    input: {
      proxies: [node('广告拦截'), node('日本01')],
      'proxy-groups': [{name: 'legacy', type: 'select', 'include-all-proxies': true, 'exclude-filter': '^广告拦截$'}],
      'sub-rules': {dedicated: ['DOMAIN,node.example,广告拦截', 'MATCH,legacy']}
    },
    subRules: {dedicated: ['DOMAIN,node.example,__SKULL_NODE__广告拦截', 'MATCH,legacy']},
    members: {legacy: ['日本01']}
  },
  {
    label: 'ad-group-alias-preserves-both-exclusion-directions',
    input: {
      proxies: [node('日本01'), node('香港01', {'dialer-proxy': '排除旧组'})],
      'proxy-groups': [
        {name: '广告拦截', type: 'select', proxies: ['香港01']},
        {name: '保留旧组', type: 'select', proxies: ['广告拦截', 'DIRECT'], 'exclude-filter': '^_'},
        {name: '排除旧组', type: 'select', proxies: ['广告拦截', '日本01', 'DIRECT'], 'exclude-filter': '^广告.*$`^DIRECT$'}
      ],
      'sub-rules': {dedicated: ['MATCH,保留旧组']}
    },
    dialers: {香港01: '排除旧组'},
    rawMembers: {保留旧组: ['__SKULL_DEP__广告拦截', 'DIRECT'], 排除旧组: ['__SKULL_DEP__广告拦截', '日本01', 'DIRECT']},
    members: {保留旧组: ['__SKULL_DEP__广告拦截', 'DIRECT'], 排除旧组: ['日本01']}
  },
  {
    label: 'ad-node-alias-preserves-automatic-filters',
    input: {
      proxies: [node('广告拦截'), node('日本01'), node('_临时')],
      'proxy-providers': {p: {type: 'inline', payload: [node('日本02'), node('香港01')]}},
      'proxy-groups': [
        {name: '仅旧节点', type: 'select', 'include-all-proxies': true, filter: '^广告拦截$', 'empty-fallback': 'DIRECT'},
        {name: '多条件', type: 'select', 'include-all': true, filter: '(?i)^广告.*$`^日本', 'exclude-filter': '^_'},
        {name: '仅下划线', type: 'select', 'include-all-proxies': true, filter: '^_'},
        {name: '显式成员', type: 'select', proxies: ['广告拦截'], filter: '^日本', 'exclude-filter': '^_'}
      ],
      'sub-rules': {dedicated: ['DOMAIN,a.example,仅旧节点', 'DOMAIN,b.example,多条件',
        'DOMAIN,c.example,仅下划线', 'MATCH,显式成员']}
    },
    members: {
      仅旧节点: ['__SKULL_NODE__广告拦截'], 多条件: ['__SKULL_NODE__广告拦截', '日本01', '日本02'],
      仅下划线: ['_临时'], 显式成员: ['__SKULL_NODE__广告拦截']
    }
  },
  {
    label: 'ad-alias-preserves-mixed-provider-order',
    input: {
      proxies: [node('香港01'), node('Google')],
      'proxy-providers': {p: {type: 'inline', payload: [node('日本02')]}},
      'proxy-groups': [
        {name: '广告拦截', type: 'select', proxies: ['香港01']},
        {name: '混合来源', type: 'select', proxies: ['广告拦截', 'DIRECT', 'Google'], use: ['p'],
          filter: '^广告拦截$`^日本`^Google$'}
      ],
      'sub-rules': {dedicated: ['MATCH,混合来源']}
    },
    rawMembers: {混合来源: ['__SKULL_DEP__广告拦截', 'DIRECT', '__SKULL_NODE__Google']},
    members: {混合来源: ['__SKULL_DEP__广告拦截', '日本02', '__SKULL_NODE__Google', 'DIRECT']}
  },
  {
    label: 'ad-node-alias-filter-preserves-dialer-edges',
    input: {
      proxies: [node('广告拦截', {'dialer-proxy': '按原名加入'}), node('日本01', {'dialer-proxy': '排除下划线'})],
      'proxy-groups': [
        {name: '按原名加入', type: 'select', 'include-all-proxies': true, filter: '^广告拦截$'},
        {name: '排除下划线', type: 'select', proxies: ['广告拦截', '日本01'], 'exclude-filter': '^_'}
      ]
    },
    dialers: {__SKULL_NODE__广告拦截: 'REJECT', 日本01: 'REJECT'},
    members: {按原名加入: ['__SKULL_NODE__广告拦截'], 排除下划线: ['__SKULL_NODE__广告拦截', '日本01']}
  },
  {
    label: 'missing-ad-outbound',
    input: {
      proxies: [node('日本01', {'dialer-proxy': '广告拦截'})],
      'proxy-groups': [{name: 'legacy', type: 'select', proxies: ['广告拦截', 'DIRECT']}],
      'sub-rules': {
        dedicated: ['DOMAIN,service.example,广告拦截', 'SUB-RULE,(NETWORK,UDP),广告拦截', 'MATCH,DIRECT'],
        广告拦截: ['MATCH,legacy']
      },
      tunnels: ['tcp,' + loop + ',广告拦截']
    },
    subRules: {
      dedicated: ['DOMAIN,service.example,REJECT', 'SUB-RULE,(NETWORK,UDP),广告拦截', 'MATCH,DIRECT'],
      广告拦截: ['MATCH,legacy']
    },
    dialers: {日本01: 'REJECT'}, tunnels: ['tcp,' + loop + ',REJECT'],
    rawMembers: {legacy: ['REJECT', 'DIRECT']}, members: {legacy: ['REJECT', 'DIRECT']},
    diagnostic: '代理依赖不存在：广告拦截'
  },
  {
    label: 'tunnel-only-dependency',
    input: {proxies: [node('日本01')], 'proxy-groups': [{name: 'Google', type: 'select', proxies: ['日本01']}],
      tunnels: [`tcp/udp,${loop},Google`, `tcp,${loop},missing`, `udp,${loop}`, objectTunnel]},
    tunnels: [`tcp/udp,${loop},__SKULL_DEP__Google`, `tcp,${loop},REJECT`, `udp,${loop}`, objectTunnel],
    hiddenGroups: ['__SKULL_DEP__Google'], members: {__SKULL_DEP__Google: ['日本01']}
  },
  {
    label: 'empty-groups-and-fallback',
    input: {proxies: [node('Google'), node('日本01', {'dialer-proxy': 'root'})], 'proxy-groups': [
      {name: 'root', type: 'select', proxies: ['blank', 'missing-members', 'filtered', 'invalid']},
      {name: 'blank', type: 'select', proxies: [], use: []},
      {name: 'missing-members', type: 'select'},
      {name: 'filtered', type: 'select', proxies: ['DIRECT'], 'exclude-filter': '^DIRECT$', 'empty-fallback': 'Google'},
      {name: 'invalid', type: 'select', proxies: ['DIRECT'], 'exclude-filter': '^DIRECT$', 'empty-fallback': 'root'}
    ]},
    dialers: {日本01: 'root'}, rawMembers: {blank: ['REJECT'], 'missing-members': ['REJECT']},
    members: {blank: ['REJECT'], 'missing-members': ['REJECT'], filtered: ['__SKULL_NODE__Google'], invalid: ['REJECT']}
  },
  {
    label: 'sub-rule-back-edges',
    input: {proxies: [node('日本01')], 'sub-rules': {
      root: ['SUB-RULE,(NETWORK,UDP),root', 'SUB-RULE,(DOMAIN,go.example),leaf', 'MATCH,DIRECT'],
      leaf: ['SUB-RULE,(DOMAIN,back.example),root', 'MATCH,DIRECT'],
      other: ['SUB-RULE,(NETWORK,TCP),leaf']
    }},
    subRules: {
      root: ['AND,((NETWORK,UDP)),REJECT', 'SUB-RULE,(DOMAIN,go.example),leaf', 'MATCH,DIRECT'],
      leaf: ['AND,((DOMAIN,back.example)),REJECT', 'MATCH,DIRECT'], other: ['SUB-RULE,(NETWORK,TCP),leaf']
    }, diagnostic: '形成循环'
  },
  {
    label: 'special-outbounds',
    input: {proxies: [node('日本01'), {name: '香港拒绝', type: 'reject'}, {name: '台湾DNS', type: 'dns'},
      {name: '韩国重匹配', type: 'rematch', 'target-rematch-name': 'example'}],
      'proxy-providers': {p: {type: 'inline', payload: [{name: '美国拒绝', type: 'reject'}, node('日本02')]}}},
    regions: ['日本聚合'], rawMembers: {全球手动: ['日本01']},
    members: {全球手动: ['日本01', '日本02'], 自动选择: ['日本01', '日本02'], 日本自动: ['日本01', '日本02']}
  }
];
