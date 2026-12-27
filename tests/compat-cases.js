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
    input: {proxies: [node('JP01')], dns: {'fake-ip-filter': ['rule-set:absent', 'rule-set:SKULL_LanIP', '+.keep.example']}}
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
