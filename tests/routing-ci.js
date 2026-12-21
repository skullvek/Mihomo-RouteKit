'use strict';
// Real-core probes use loopback sinks, synthetic DNS and synthetic rule providers.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const dgram = require('node:dgram');
const {Resolver} = require('node:dns').promises;
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {SCRIPTS, FLCLASH_TRACE, execute} = require('./helpers');
const {node} = require('./repair-cases');

async function bindUDP(sockets) {
  const socket = dgram.createSocket('udp4');
  sockets.push(socket);
  socket.bind(0, '127.0.0.1');
  await once(socket, 'listening');
  return socket;
}

async function dnsResponder(lastOctet, sockets) {
  const socket = await bindUDP(sockets);
  socket.on('message', (query, remote) => {
    // A response to one uncompressed A-record question from Mihomo.
    let end = 12;
    while (end < query.length && query[end] > 0) end += query[end] + 1;
    if (end + 5 > query.length || query.readUInt16BE(end + 1) !== 1) return;
    const headerAndQuestion = Buffer.from(query.subarray(0, end + 5));
    headerAndQuestion.writeUInt16BE(0x8180, 2);
    headerAndQuestion.writeUInt16BE(1, 6);
    headerAndQuestion.writeUInt16BE(0, 8);
    headerAndQuestion.writeUInt16BE(0, 10);
    const answer = Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 30, 0, 4, 127, 0, 0, lastOctet]);
    socket.send(Buffer.concat([headerAndQuestion, answer]), remote.port, remote.address);
  });
  return 'udp://127.0.0.1:' + socket.address().port;
}

function readBytes(socket, count) {
  return new Promise((resolve, reject) => {
    if (socket.destroyed) return reject(new Error('SOCKS reply closed early'));
    const onClose = () => {
      socket.off('readable', read);
      reject(new Error('SOCKS reply closed early'));
    };
    function read() {
      const buffer = socket.read(count);
      if (buffer === null) return;
      socket.off('readable', read);
      socket.off('close', onClose);
      resolve(buffer);
    }
    socket.once('close', onClose);
    socket.on('readable', read);
    read();
  });
}

async function sendSocksUDP(port, host, dstPort, check) {
  const control = net.createConnection(port, '127.0.0.1');
  const sockets = [];
  control.setTimeout(5000, () => control.destroy());
  control.on('error', () => {}); // A failed exchange also rejects on closure.
  try {
    await once(control, 'connect');
    control.write(Buffer.from([5, 1, 0]));
    assert.deepEqual(await readBytes(control, 2), Buffer.from([5, 0]));
    control.write(Buffer.from([5, 3, 0, 1, 0, 0, 0, 0, 0, 0]));
    const reply = await readBytes(control, 10);
    assert.deepEqual(reply.subarray(0, 4), Buffer.from([5, 0, 0, 1]));
    const packet = net.isIPv4(host)
      ? Buffer.concat([Buffer.from([0, 0, 0, 1, ...host.split('.').map(Number)]), Buffer.from([dstPort >> 8, dstPort & 255, 1])])
      : (() => {
          const domain = Buffer.from(host);
          return Buffer.concat([Buffer.from([0, 0, 0, 3, domain.length]), domain, Buffer.from([dstPort >> 8, dstPort & 255, 1])]);
        })();
    const udp = await bindUDP(sockets);
    await new Promise((resolve, reject) => {
      udp.send(packet, reply.readUInt16BE(8), '127.0.0.1', error => error ? reject(error) : resolve());
    });
    await check();
  } finally {
    for (const socket of sockets) socket.close();
    control.destroy();
  }
}

async function sendHttpConnect(port, host, dstPort, check) {
  const tcp = net.createConnection(port, '127.0.0.1');
  tcp.on('error', () => {});
  try {
    await once(tcp, 'connect', {signal: AbortSignal.timeout(5000)});
    const target = host + ':' + dstPort;
    tcp.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    await check(target);
  } finally {
    tcp.destroy();
  }
}

async function routingRuntime(script, directory, origin, setDirectAvailable, tools) {
  const {binary, fullConfig, reservePort, request, eventually, stop} = tools;
  const output = execute(script, {proxies: [node('NoUDP', {server: '127.0.0.1', port: 1, udp: false})]});
  const out = fullConfig(output, directory, origin);
  const controller = await reservePort();
  const inbound = await reservePort();
  const dnsPort = await reservePort();
  out.mode = 'rule';
  out['external-controller'] = '127.0.0.1:' + controller;
  out['mixed-port'] = inbound;
  const ipCheck = 'ip-check.example';
  const ipCheckDns = 'dns.ip-check.example';
  const traceHost = 'trace.flclash.example';
  const traceQuery = 'inner-probe.example';
  const checkInnerTrace = script === SCRIPTS[1];
  const overlap = 'shared-ai.example';
  const localGemini = 'local.ai.google.dev';
  out['rule-providers'].SKULL_IPCheck?.payload.push(ipCheck, ipCheckDns);
  const otherHost = 'probe.' + ipCheck;
  const otherDns = 'probe.' + ipCheckDns;
  const aiGroup = '国产 AI 国际版';
  const aiHost = 'ai-intl.example';
  const aiDns = 'dns.ai-intl.example';
  const cnAI = 'ai-cn.example';
  const cnAIDns = 'dns.ai-cn.example';
  out['rule-providers'].SKULL_ChinaAIInternational?.payload.push(aiHost, aiDns);
  const sets = {
    SKULL_Google: ['probe.ai.google.dev', 'google-udp.example', '+.gemini.google.com', '+.gemini.google'],
    SKULL_Microsoft: ['xboxlive.com'], SKULL_Xbox: ['xboxlive.com'],
    SKULL_China: ['+.today.ai', '+.larksuite.com', 'dns.probe.ai.google.dev', ipCheck, ipCheckDns,
      otherHost, otherDns, aiHost, aiDns, cnAI, cnAIDns, 'chat.qwen.ai', 'ip.cn', 'myip.ipip.net',
      '+.gemini.google.com', '+.gemini.google', overlap, localGemini],
    SKULL_Foreign: ['overseas.example']
  };
  if (checkInnerTrace) sets.SKULL_Foreign.push(traceHost);
  for (const [name, domains] of Object.entries(sets)) fs.writeFileSync(out['rule-providers'][name].path, domains.join('\n') + '\n');
  fs.writeFileSync(out['rule-providers'].SKULL_ChinaIP.path, '127.0.0.2/32\n');
  for (const name of ['SKULL_Lan', 'SKULL_CustomDirect', 'SKULL_CustomProxy', 'SKULL_OpenAI', 'SKULL_Claude', 'SKULL_Gemini']) {
    out['rule-providers'][name] = {...output['rule-providers'][name],
      url: origin + '/' + name, path: path.join(directory, name + '.cache'), proxy: 'DIRECT'};
  }
  out['rule-providers'].SKULL_Lan.payload = [...output['rule-providers'].SKULL_Lan.payload, localGemini];
  for (const name of ['SKULL_OpenAI', 'SKULL_Claude']) {
    out['rule-providers'][name].payload = [...output['rule-providers'][name].payload, overlap];
  }
  out.proxies.push({name: 'RouteMarker', type: 'reject'});
  const probes = [
    ['today.ai', /DomainSuffix\(today\.ai\) using REJECT/],
    ['larksuite.com', /RuleSet\(SKULL_CustomProxy\) using REJECT/],
    ['chatgpt.com', /RuleSet\(SKULL_OpenAI\) using REJECT/],
    ['claude.ai', /RuleSet\(SKULL_Claude\) using REJECT/],
    ['overseas.example', /RuleSet\(SKULL_Foreign\) using REJECT/],
    ['probe.ai.google.dev', /DomainSuffix\(ai\.google\.dev\) using .*RouteMarker/],
    ['google-udp.example', /RuleSet\(SKULL_Google\) using REJECT/],
    ['gemini.google.com', /DomainSuffix\(gemini\.google\.com\) using .*RouteMarker/],
    ['gemini.google', /DomainSuffix\(gemini\.google\) using .*RouteMarker/],
    ['0.pool.ntp.org', /DomainSuffix\(pool\.ntp\.org\) using DIRECT/],
    ['xboxlive.com', /RuleSet\(SKULL_Xbox\) using 游戏平台\[DIRECT\]/],
    ['wise.com', /RuleSet\(SKULL_CustomDirect\) using DIRECT/],
    ['16688.store', /RuleSet\(SKULL_CustomDirect\) using DIRECT/],
    ['router.lan', /RuleSet\(SKULL_Lan\) using DIRECT/],
    [ipCheck, /RuleSet\(SKULL_IPCheck\) using REJECT/],
    [otherHost, /RuleSet\(SKULL_China\) using DIRECT/],
    [aiHost, /RuleSet\(SKULL_ChinaAIInternational\) using REJECT/],
    [cnAI, /RuleSet\(SKULL_China\) using DIRECT/],
    ['unclassified.example', /match Match using REJECT/i]
  ];
  out.hosts = Object.fromEntries([...probes.map(([host]) => host), 'next.example', 'new-proxy.example', 'fresh.today.ai', 'after-refresh.16688.store', 'after-refresh.qoder.com'].map(host => [host, '127.0.0.1']));
  out.hosts['overseas.example'] = '127.0.0.2'; // Would otherwise hit the synthetic ChinaIP direct rule.
  out.hosts['google-udp.example'] = '127.0.0.2'; // Would otherwise fall through to synthetic ChinaIP direct.
  if (checkInnerTrace) {
    assert.ok(out.rules.includes(FLCLASH_TRACE + ',全球手动'));
    out.rules = out.rules.map(rule => rule.startsWith(FLCLASH_TRACE + ',')
      ? rule.replace('www.cloudflare.com', traceHost) : rule);
    out.hosts[traceHost] = '127.0.0.1';
    // Attach it explicitly below; production excludes reject adapters from node candidates.
    out.proxies.push({name: 'ForeignRouteMarker', type: 'reject'});
  }
  const sockets = [];
  let child;
  let closed;
  let log = '';
  try {
    const sink = await bindUDP(sockets);
    const dstPort = sink.address().port;
    const [domestic, foreign, gemini, lan, manual, aiInternational, chatgpt, claude] =
      await Promise.all([2, 3, 4, 5, 6, 7, 8, 9].map(n => dnsResponder(n, sockets)));
    // CVR 2.6.0 sorts string keys on the way to the core. FlClash does not.
    if (!checkInnerTrace) {
      out.dns['nameserver-policy'] = Object.fromEntries(Object.entries(out.dns['nameserver-policy'])
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    }
    // Keep each policy key intact and give different outlets different loopback responses.
    const dnsByGroup = new Map([['DIRECT', domestic], ['Gemini / NotebookLM', gemini],
      ['全球手动', manual], [aiGroup, aiInternational], ['ChatGPT', chatgpt], ['Claude', claude]]);
    const loopbackDns = urls => [urls[0] === 'system' ? lan : dnsByGroup.get(urls[0].split('#')[1]) ?? foreign];
    for (const [key, upstreams] of Object.entries(out.dns['nameserver-policy'])) {
      out.dns['nameserver-policy'][key] = loopbackDns(upstreams);
    }
    // Stock Mihomo's TCP DNS dialer uses the same INNER metadata as FlClash's probe.
    if (checkInnerTrace) out.dns['nameserver-policy'][traceQuery] = [`tcp://${traceHost}:443#RULES`];
    Object.assign(out.dns, {listen: '127.0.0.1:' + dnsPort, 'enhanced-mode': 'redir-host', 'respect-rules': false,
      nameserver: [foreign], 'default-nameserver': [domestic], 'direct-nameserver': [domestic], 'proxy-server-nameserver': [domestic]});
    for (const group of out['proxy-groups']) {
      group.type = 'select';
      for (const key of ['url', 'interval', 'tolerance', 'timeout', 'lazy']) delete group[key];
      if (group.name === '全球手动' || group.name === '自动选择') {
        delete group['exclude-type'];
        delete group['include-all'];
        group.proxies = ['NoUDP', 'RouteMarker'];
        if (group.name === '自动选择' && checkInnerTrace) group.proxies.push('ForeignRouteMarker');
      }
      if (group.name === 'Gemini / NotebookLM') {
        group.proxies = ['RouteMarker'];
        group['default-selected'] = 'RouteMarker';
      }
    }
    const configPath = path.join(directory, 'routing.json');
    fs.writeFileSync(configPath, JSON.stringify(out, null, 2));
    child = spawn(binary, ['-d', directory, '-f', configPath], {stdio: ['ignore', 'pipe', 'pipe']});
    child.stdout.on('data', data => { log += data; });
    child.stderr.on('data', data => { log += data; });
    closed = once(child, 'close');
    const endpoint = 'http://127.0.0.1:' + controller;
    await eventually('routing ready', child, () => log, async () => {
      const proxies = (await request(endpoint + '/proxies')).proxies;
      assert.equal(proxies.NoUDP.udp, false);
      assert.equal(proxies['全球手动'].now, 'NoUDP');
      assert.equal(proxies['Gemini / NotebookLM'].now, 'RouteMarker');
      assert.equal(proxies[aiGroup].now, '全球手动');
      assert.match(log, /initial rule provider SKULL_CustomDirect error/i);
      assert.match(log, /initial rule provider SKULL_Lan error/i);
      assert.match(log, /initial rule provider SKULL_CustomProxy error/i);
      assert.match(log, /initial rule provider SKULL_OpenAI error/i);
      assert.match(log, /initial rule provider SKULL_Claude error/i);
      assert.match(log, /initial rule provider SKULL_Gemini error/i);
    });
    const resolver = new Resolver({timeout: 500, tries: 1});
    resolver.setServers(['127.0.0.1:' + dnsPort]);
    for (const [host, result] of [['dns.probe.ai.google.dev', 4], ['dns.today.ai', 3], ['dns.larksuite.com', 3],
      ['dns.wise.com', 2], ['dns.router.lan', 5], [ipCheckDns, 6], [otherDns, 2], [aiDns, 7], [cnAIDns, 2],
      ['chat.qwen.ai', 7], ['ip.cn', 6], ['myip.ipip.net', 6], ['dns.gemini.google.com', 4], ['dns.gemini.google', 4],
      ['dns.pool.ntp.org', 2], [localGemini, 5], [overlap, 8]]) {
      await eventually('DNS ' + host, child, () => log, async () => {
        assert.deepEqual(await resolver.resolve4(host), ['127.0.0.' + result]);
      });
    }
    const checkRoute = (host, evidence) => sendSocksUDP(inbound, host, dstPort, () => eventually('UDP ' + host, child, () => log, () => {
      assert.match(log.split('\n').filter(line => line.includes(host + ':' + dstPort)).join('\n'), evidence);
    }));
    for (const [host, evidence] of probes) await checkRoute(host, evidence);
    const select = (group, name) => request(endpoint + '/proxies/' + encodeURIComponent(group), {
      method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({name})
    });
    // Switch only the new AI group away from the manual/foreign NoUDP node.
    await select('自动选择', 'RouteMarker');
    await select(aiGroup, '自动选择');
    const aiSelections = (await request(endpoint + '/proxies')).proxies;
    assert.equal(aiSelections[aiGroup].now, '自动选择');
    assert.equal(aiSelections['全球手动'].now, 'NoUDP');
    assert.equal(aiSelections['国外流量'].now, '全球手动');
    await checkRoute(aiHost, /RuleSet\(SKULL_ChinaAIInternational\) using 国产 AI 国际版\[RouteMarker\]/);

    // IP checks still follow 全球手动, even when 国外流量 points elsewhere.
    await select('自动选择', 'NoUDP');
    await select('国外流量', '自动选择');
    await select('全球手动', 'RouteMarker');
    const proxies = (await request(endpoint + '/proxies')).proxies;
    assert.equal(proxies['自动选择'].now, 'NoUDP');
    assert.equal(proxies['国外流量'].now, '自动选择');
    assert.equal(proxies['全球手动'].now, 'RouteMarker');
    const manualRoute = /RuleSet\(SKULL_IPCheck\) using 全球手动\[RouteMarker\]/;
    await checkRoute(ipCheck, manualRoute);
    const checkTCP = (target, evidence) => eventually('TCP ' + target, child, () => log, () => {
      assert.match(log.split('\n').filter(line => line.includes('[TCP]') && line.includes(target)).join('\n'), evidence);
    });
    await sendHttpConnect(inbound, ipCheck, dstPort, target => checkTCP(target, manualRoute));
    if (checkInnerTrace) {
      await select('自动选择', 'ForeignRouteMarker');
      await sendHttpConnect(inbound, traceHost, 443, target =>
        checkTCP(target, /RuleSet\(SKULL_Foreign\) using 国外流量\[ForeignRouteMarker\]/));
      // Reject markers produce a route log but no useful DNS reply.
      await resolver.resolve4(traceQuery).catch(() => {});
      await checkTCP(traceHost + ':443', /match AND\(.*InType,INNER.* using 全球手动\[RouteMarker\]/);
      // Restore the UDP-disabled node for the provider refresh checks below.
      await select('自动选择', proxies['自动选择'].now);
    }
    setDirectAvailable();
    await request(endpoint + '/providers/rules/SKULL_CustomDirect', {method: 'PUT'});
    await checkRoute('next.example', /RuleSet\(SKULL_CustomDirect\) using DIRECT/);
    await request(endpoint + '/providers/rules/SKULL_CustomProxy', {method: 'PUT'});
    await checkRoute('new-proxy.example', /RuleSet\(SKULL_CustomProxy\) using REJECT/);
    await checkRoute('fresh.today.ai', /DomainSuffix\(today\.ai\) using REJECT/);
    // Successful refreshes replace the embedded fallback snapshots instead of merging with them.
    await checkRoute('after-refresh.16688.store', /match Match using REJECT/i);
    await checkRoute('after-refresh.qoder.com', /match Match using REJECT/i);
  } finally {
    if (child) await stop(child, closed);
    for (const socket of sockets) socket.close();
    fs.writeFileSync(path.join(directory, 'routing.log'), log);
  }
}

async function fakeIpRuntime(script, directory, origin, tools) {
  const {binary, fullConfig, reservePort, eventually, stop} = tools;
  const output = execute(script, {proxies: [node('日本01')], dns: {'fake-ip-filter': ['+.airport.example']}});
  const out = fullConfig(output, directory, origin);
  const dnsPort = await reservePort();
  fs.writeFileSync(out['rule-providers'].SKULL_FakeIPFilter.path, 'provider-bypass.example\n');
  const sockets = [];
  let child;
  let closed;
  let log = '';
  try {
    const upstream = await dnsResponder(12, sockets);
    for (const key of Object.keys(out.dns['nameserver-policy'])) out.dns['nameserver-policy'][key] = [upstream];
    assert.equal(out.dns['enhanced-mode'], 'fake-ip');
    assert.equal(out.dns['fake-ip-filter-mode'], 'blacklist');
    Object.assign(out.dns, {listen: '127.0.0.1:' + dnsPort, 'respect-rules': false,
      nameserver: [upstream], 'default-nameserver': [upstream], 'direct-nameserver': [upstream],
      'proxy-server-nameserver': [upstream]});
    // DNS only: do not initiate a health check or send any proxy traffic.
    for (const group of out['proxy-groups']) {
      group.type = 'select';
      for (const key of ['url', 'interval', 'tolerance', 'timeout', 'lazy']) delete group[key];
    }
    const configPath = path.join(directory, 'fake-ip.json');
    fs.writeFileSync(configPath, JSON.stringify(out, null, 2));
    child = spawn(binary, ['-d', directory, '-f', configPath], {stdio: ['ignore', 'pipe', 'pipe']});
    child.stdout.on('data', data => { log += data; });
    child.stderr.on('data', data => { log += data; });
    closed = once(child, 'close');
    const resolver = new Resolver({timeout: 500, tries: 1});
    resolver.setServers(['127.0.0.1:' + dnsPort]);
    for (const [host, expected] of [['fresh.example', /^198\.18\./],
      ['gateway.lan', '127.0.0.12'], ['nas.home.arpa', '127.0.0.12'], ['host.localdomain', '127.0.0.12'],
      ['localhost.sec.qq.com', '127.0.0.12'], ['localhost.work.weixin.qq.com', '127.0.0.12'],
      ['cn.ntp.org.cn', '127.0.0.12'], ['time.test.org', '127.0.0.12'], ['ntp.test.org', '127.0.0.12'],
      ['node.airport.example', '127.0.0.12'],
      ['provider-bypass.example', '127.0.0.12'], ['not-provider-bypass.example', /^198\.18\./]]) {
      await eventually('Fake-IP ' + host, child, () => log, async () => {
        const addresses = await resolver.resolve4(host);
        assert.equal(addresses.length, 1);
        if (expected instanceof RegExp) assert.match(addresses[0], expected);
        else assert.equal(addresses[0], expected);
      });
    }
  } finally {
    if (child) await stop(child, closed);
    for (const socket of sockets) socket.close();
    fs.writeFileSync(path.join(directory, 'fake-ip.log'), log);
  }
}

async function offlineFallbackRuntime(script, directory, origin, tools) {
  const {binary, fullConfig, reservePort, eventually, stop} = tools;
  const output = execute(script, {proxies: [node('NoUDP', {server: '127.0.0.1', port: 1, udp: false})]});
  const out = fullConfig(output, directory, origin);
  const controller = await reservePort();
  const inbound = await reservePort();
  const dnsPort = await reservePort();
  out.mode = 'rule';
  out['external-controller'] = '127.0.0.1:' + controller;
  out['mixed-port'] = inbound;
  for (const name of ['SKULL_LanIP', 'SKULL_China']) {
    out['rule-providers'][name] = {...output['rule-providers'][name],
      url: origin + '/' + name, path: path.join(directory, name + '.cache'), proxy: 'DIRECT'};
  }
  const sockets = [];
  let child;
  let closed;
  let log = '';
  try {
    const sink = await bindUDP(sockets);
    const dstPort = sink.address().port;
    const [domestic, foreign] = await Promise.all([2, 3].map(n => dnsResponder(n, sockets)));
    if (script === SCRIPTS[0]) {
      out.dns['nameserver-policy'] = Object.fromEntries(Object.entries(out.dns['nameserver-policy'])
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    }
    for (const [key, upstreams] of Object.entries(out.dns['nameserver-policy'])) {
      out.dns['nameserver-policy'][key] = [upstreams[0].endsWith('#DIRECT') ? domestic : foreign];
    }
    Object.assign(out.dns, {listen: '127.0.0.1:' + dnsPort, 'enhanced-mode': 'redir-host', 'respect-rules': false,
      nameserver: [foreign], 'default-nameserver': [domestic], 'direct-nameserver': [domestic],
      'proxy-server-nameserver': [domestic]});
    for (const group of out['proxy-groups']) {
      group.type = 'select';
      for (const key of ['url', 'interval', 'tolerance', 'timeout', 'lazy']) delete group[key];
      if (group.name === '全球手动' || group.name === '自动选择') {
        delete group['exclude-type'];
        delete group['include-all'];
        group.proxies = ['NoUDP'];
      }
    }
    const configPath = path.join(directory, 'offline.json');
    fs.writeFileSync(configPath, JSON.stringify(out, null, 2));
    child = spawn(binary, ['-d', directory, '-f', configPath], {stdio: ['ignore', 'pipe', 'pipe']});
    child.stdout.on('data', data => { log += data; });
    child.stderr.on('data', data => { log += data; });
    closed = once(child, 'close');
    await eventually('offline fallback providers failed over', child, () => log, () => {
      assert.match(log, /initial rule provider SKULL_LanIP error/i);
      assert.match(log, /initial rule provider SKULL_China error/i);
    });
    const resolver = new Resolver({timeout: 500, tries: 1});
    resolver.setServers(['127.0.0.1:' + dnsPort]);
    for (const [host, expected] of [
      ['offline-fallback.cn', '127.0.0.2'],
      ['offline-fallback.xn--fiqs8s', '127.0.0.2'],
      ['ip.cn', '127.0.0.3'],
      ['offline-fallback.example', '127.0.0.3']
    ]) {
      await eventually('offline DNS ' + host, child, () => log, async () => {
        assert.deepEqual(await resolver.resolve4(host), [expected]);
      });
    }
    await sendSocksUDP(inbound, '127.0.0.1', dstPort, () => eventually('offline SKULL_LanIP UDP', child, () => log, () => {
      assert.match(log.split('\n').filter(line => line.includes('127.0.0.1:' + dstPort)).join('\n'),
        /RuleSet\(SKULL_LanIP\) using DIRECT/);
    }));
  } finally {
    if (child) await stop(child, closed);
    for (const socket of sockets) socket.close();
    fs.writeFileSync(path.join(directory, 'offline.log'), log);
  }
}

module.exports = {routingRuntime, fakeIpRuntime, offlineFallbackRuntime};
