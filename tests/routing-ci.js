'use strict';
// Real-core probes use loopback sinks, synthetic DNS and synthetic rule providers.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const dgram = require('node:dgram');
const {Resolver} = require('node:dns').promises;
const {execFileSync, spawn} = require('node:child_process');
const {once} = require('node:events');
const {SCRIPTS, FLCLASH_TRACE, execute} = require('./helpers');
const {node} = require('./repair-cases');
const failedLookup = 'failure.service.airport.example';

async function bindUDP(sockets, address = '127.0.0.1') {
  const socket = dgram.createSocket('udp4');
  sockets.push(socket);
  socket.bind(0, address);
  await once(socket, 'listening');
  return socket;
}

// TCP-only reservation can hand the core an address already occupied by a mock UDP resolver.
// Bind the responders first, then hold all reservations until the last one succeeds.
async function corePorts(count) {
  const sockets = [];
  const ports = [];
  try {
    for (let attempt = 0; ports.length < count && attempt < 32; attempt++) {
      const tcp = net.createServer();
      tcp.listen(0, '127.0.0.1');
      await once(tcp, 'listening');
      sockets.push(tcp);
      const udp = dgram.createSocket('udp4');
      const port = tcp.address().port;
      try {
        udp.bind(port, '127.0.0.1');
        await once(udp, 'listening');
        sockets.push(udp);
        ports.push(port);
      } catch (error) {
        udp.close();
        if (error.code !== 'EADDRINUSE') throw error;
      }
    }
    assert.equal(ports.length, count, 'not enough free TCP/UDP port pairs');
    return ports;
  } finally {
    await Promise.all(sockets.map(socket => new Promise(resolve => socket.close(resolve))));
  }
}

function dnsReady(log, port) {
  for (const network of ['TCP', 'UDP']) {
    assert.ok(log.includes(`DNS server(${network}) listening at: 127.0.0.1:${port}`), `${network} DNS not ready`);
  }
}

function dnsReply(query, lastOctet, seen) {
  let end = 12;
  const labels = [];
  while (end < query.length && query[end] > 0) {
    const length = query[end++];
    if (length > 63 || end + length > query.length) return;
    labels.push(query.toString('ascii', end, end + length));
    end += length;
  }
  if (end + 5 > query.length) return;
  const type = query.readUInt16BE(end + 1);
  const host = labels.join('.').toLowerCase();
  seen.push({host, type, server: lastOctet});
  // Only the CONNECT proxy fails. A domestic fallback would return a valid A answer.
  const fail = lastOctet === 12 && host === failedLookup;
  const answerA = type === 1 && !fail;
  const reply = Buffer.from(query.subarray(0, end + 5));
  reply.writeUInt16BE(fail ? 0x8182 : 0x8180, 2);
  reply.writeUInt16BE(answerA ? 1 : 0, 6);
  reply.writeUInt16BE(0, 8);
  reply.writeUInt16BE(0, 10);
  const answer = Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 30, 0, 4, 127, 0, 0, lastOctet]);
  return answerA ? Buffer.concat([reply, answer]) : reply;
}

async function dnsResponder(lastOctet, sockets, seen = []) {
  const socket = await bindUDP(sockets);
  socket.on('message', (query, remote) => {
    const reply = dnsReply(query, lastOctet, seen);
    if (reply) socket.send(reply, remote.port, remote.address);
  });
  return 'udp://127.0.0.1:' + socket.address().port;
}

// Terminate DNS-over-TCP inside the loopback CONNECT proxy. No forwarding or public DNS.
async function dnsProxy(seen, peers) {
  const server = require('node:http').createServer((req, res) => res.writeHead(400).end());
  server.on('connect', (req, socket, head) => {
    socket.on('error', () => {});
    if (req.url !== '127.0.0.1:' + server.address().port) return socket.destroy();
    peers.add(socket);
    socket.once('close', () => peers.delete(socket));
    socket.setTimeout(3000, () => socket.destroy());
    const newline = String.fromCharCode(13, 10);
    socket.write('HTTP/1.1 200 Connection Established' + newline + newline);
    let data = head;
    const consume = () => {
      if (data.length < 2 || data.length < 2 + data.readUInt16BE(0)) return;
      const reply = dnsReply(data.subarray(2), 12, seen);
      if (!reply) return socket.destroy();
      const length = Buffer.alloc(2);
      length.writeUInt16BE(reply.length);
      socket.end(Buffer.concat([length, reply]));
    };
    socket.on('data', chunk => { data = Buffer.concat([data, chunk]); consume(); });
    consume();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

function assertQueries(seen, host, type, server) {
  const actual = seen.filter(q => q.host === host && q.type === type).map(q => q.server);
  assert.deepEqual([...new Set(actual)], server == null ? [] : [server], `DNS ${host} type ${type}: forbidden or missing resolver`);
}

// Send one raw query to check empty answers, including SVCB/HTTPS and SERVFAIL.
async function queryType(port, host, type, expectedRcode = 0) {
  const socket = dgram.createSocket('udp4');
  try {
    const header = Buffer.from([0x43, 0x49, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
    const labels = host.split('.').map(label => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)]));
    const packet = Buffer.concat([header, ...labels, Buffer.from([0, 0, type, 0, 1])]);
    const response = once(socket, 'message', {signal: AbortSignal.timeout(4000)});
    socket.send(packet, port, '127.0.0.1');
    const [reply] = await response;
    assert.equal(reply.readUInt16BE(0), 0x4349);
    assert.equal(reply[3] & 15, expectedRcode, host);
    assert.equal(reply.readUInt16BE(6), 0, host);
  } finally {
    socket.close();
  }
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

async function sendSocksUDP(sockets, port, host, dstPort, check) {
  const control = net.createConnection(port, '127.0.0.1');
  control.setTimeout(5000, () => control.destroy());
  control.on('error', () => {}); // A failed exchange also rejects on closure.
  try {
    await once(control, 'connect');
    control.write(Buffer.from([5, 1, 0]));
    assert.deepEqual(await readBytes(control, 2), Buffer.from([5, 0]));
    control.write(Buffer.from([5, 3, 0, 1, 0, 0, 0, 0, 0, 0]));
    const reply = await readBytes(control, 10);
    assert.deepEqual(reply.subarray(0, 4), Buffer.from([5, 0, 0, 1]));
    // Hold source ports until the core exits. Reusing a NAT key skips rule selection.
    const udp = await bindUDP(sockets);
    async function send(target, port) {
      const domain = Buffer.from(target);
      const addr = net.isIPv4(target) ? Buffer.from([1, ...target.split('.').map(Number)])
        : Buffer.concat([Buffer.from([3, domain.length]), domain]);
      const packet = Buffer.concat([Buffer.alloc(3), addr, Buffer.from([port >> 8, port & 255, 1])]);
      await new Promise((resolve, reject) => {
        udp.send(packet, reply.readUInt16BE(8), '127.0.0.1', error => error ? reject(error) : resolve());
      });
    }
    await send(host, dstPort);
    await check(send);
  } finally {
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

async function routingRuntime(script, directory, origin, setRulesAvailable, tools) {
  const {binary, fullConfig, request, eventually, stop} = tools;
  const output = execute(script, {proxies: [node('NoUDP', {server: '127.0.0.1', port: 1, udp: false})]});
  const out = fullConfig(output, directory, origin);
  out.mode = 'rule';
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
    SKULL_Google: ['ad-google.example', 'probe.ai.google.dev', 'google-udp.example', 'dns-service.example', '+.gemini.google.com', '+.gemini.google'],
    SKULL_Microsoft: ['xboxlive.com', '+.github.com', '+.windows.net', 'login.example', 'office-cn.example'],
    SKULL_MicrosoftCN: ['office-cn.example'],
    SKULL_Apple: ['apple-intl.example', 'apple-cn.example'], SKULL_AppleCN: ['apple-cn.example'],
    SKULL_Xbox: ['xboxlive.com', 'cdn.example', 'manual-game.example'], SKULL_GamesDownloadCN: ['cdn.example'],
    SKULL_China: ['ad-cn.example', '+.today.ai', '+.larksuite.com', '+.aliyuncs.com', '+.tencentcos.cn', '+.ibytedtos.com',
      'dns.probe.ai.google.dev', 'manual-game.example', ipCheck, ipCheckDns,
      otherHost, otherDns, aiHost, aiDns, cnAI, cnAIDns, 'chat.qwen.ai', 'ip.cn', 'myip.ipip.net',
      '+.gemini.google.com', '+.gemini.google', overlap, localGemini, 'dns-service.example', 'dns-shared.example', 'cdn.example'],
    SKULL_Foreign: ['ad-foreign.example', 'overseas.example', 'dns-shared.example', 'office-cn.example', 'apple-cn.example',
      'cdn.example', 'www.antdigital.com', 'ntp.aliyun.com', '+.pool.ntp.org']
  };
  if (checkInnerTrace) sets.SKULL_Foreign.push(traceHost);
  for (const [name, domains] of Object.entries(sets)) fs.writeFileSync(out['rule-providers'][name].path, domains.join('\n') + '\n');
  fs.writeFileSync(out['rule-providers'].SKULL_ChinaIP.path, '127.0.0.2/32\n');
  for (const name of ['SKULL_Lan', 'SKULL_CustomDirect', 'SKULL_CustomProxy', 'SKULL_Ads', 'SKULL_OpenAI', 'SKULL_Claude', 'SKULL_Gemini', 'SKULL_GitHub']) {
    out['rule-providers'][name] = {...output['rule-providers'][name],
      url: origin + '/' + name, path: path.join(directory, name + '.cache'), proxy: 'DIRECT'};
  }
  out['rule-providers'].SKULL_Lan.payload = [...output['rule-providers'].SKULL_Lan.payload, localGemini];
  // Loopback updates use text. Upstream CI exercises the actual downloaded MRS.
  out['rule-providers'].SKULL_Ads.format = 'text';
  for (const name of ['SKULL_OpenAI', 'SKULL_Claude']) {
    out['rule-providers'][name].payload = [...output['rule-providers'][name].payload, overlap];
  }
  out.proxies.push({name: 'RouteMarker', type: 'reject'});
  const probes = [
    ['today.ai', /DomainSuffix\(today\.ai\) using REJECT/],
    ['larksuite.com', /RuleSet\(SKULL_CustomProxy\) using REJECT/],
    ['api.github.com', /RuleSet\(SKULL_GitHub\) using REJECT/],
    ['openaiassets.blob.core.windows.net', /RuleSet\(SKULL_OpenAI\) using REJECT/],
    ['chatgpt.com', /RuleSet\(SKULL_OpenAI\) using REJECT/],
    ['claude.ai', /RuleSet\(SKULL_Claude\) using REJECT/],
    ['overseas.example', /RuleSet\(SKULL_Foreign\) using REJECT/],
    ['probe.ai.google.dev', /DomainSuffix\(ai\.google\.dev\) using .*RouteMarker/],
    ['google-udp.example', /RuleSet\(SKULL_Google\) using REJECT/],
    ['gemini.google.com', /DomainSuffix\(gemini\.google\.com\) using .*RouteMarker/],
    ['gemini.google', /DomainSuffix\(gemini\.google\) using .*RouteMarker/],
    ['xboxlive.com', /RuleSet\(SKULL_Xbox\) using REJECT/],
    ['wise.com', /RuleSet\(SKULL_CustomDirect\) using DIRECT/],
    ['16688.store', /RuleSet\(SKULL_CustomDirect\) using DIRECT/],
    ['router.lan', /RuleSet\(SKULL_Lan\) using DIRECT/],
    [ipCheck, /RuleSet\(SKULL_IPCheck\) using REJECT/],
    [otherHost, /RuleSet\(SKULL_China\) using DIRECT/],
    [aiHost, /RuleSet\(SKULL_ChinaAIInternational\) using REJECT/],
    [cnAI, /RuleSet\(SKULL_China\) using DIRECT/]
  ];
  out.hosts = Object.fromEntries(probes.map(([host]) => [host, '127.0.0.1']));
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
    const seen = [];
    const [domestic, foreign, gemini, lan, manual, aiInternational, chatgpt, claude] =
      await Promise.all([2, 3, 4, 5, 6, 7, 8, 9].map(n => dnsResponder(n, sockets, seen)));
    const udpProxy = await bindUDP(sockets);
    let proxyPackets = 0;
    udpProxy.on('message', () => { proxyPackets++; });
    out.proxies.push(node('SupportsUDP', {server: '127.0.0.1', port: udpProxy.address().port, udp: true}));
    const [controller, inbound, dnsPort] = await corePorts(3);
    out['external-controller'] = '127.0.0.1:' + controller;
    out['mixed-port'] = inbound;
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
      nameserver: [foreign], 'default-nameserver': [domestic], 'proxy-server-nameserver': [domestic]});
    for (const group of out['proxy-groups']) {
      group.type = 'select';
      for (const key of ['url', 'interval', 'tolerance', 'timeout', 'lazy']) delete group[key];
      if (group.name === '全球手动' || group.name === '自动选择') {
        delete group['exclude-type'];
        delete group['include-all'];
        group.proxies = ['NoUDP', 'RouteMarker', 'SupportsUDP'];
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
      dnsReady(log, dnsPort);
      assert.equal(proxies.SupportsUDP.udp, true);
      assert.equal(proxies.NoUDP.udp, false);
      assert.equal(proxies['全球手动'].now, 'NoUDP');
      assert.equal(proxies['广告拦截'].now, 'REJECT');
      assert.match(log, /initial rule provider SKULL_Ads error/i);
      assert.equal(proxies['Gemini / NotebookLM'].now, 'RouteMarker');
      for (const name of [aiGroup, 'Microsoft', 'Apple', '游戏平台']) assert.equal(proxies[name].now, '全球手动', name);
      assert.match(log, /initial rule provider SKULL_CustomDirect error/i);
      assert.match(log, /initial rule provider SKULL_Lan error/i);
      assert.match(log, /initial rule provider SKULL_CustomProxy error/i);
      assert.match(log, /initial rule provider SKULL_OpenAI error/i);
      assert.match(log, /initial rule provider SKULL_Claude error/i);
      assert.match(log, /initial rule provider SKULL_Gemini error/i);
      assert.match(log, /initial rule provider SKULL_GitHub error/i);
    });
    const resolver = new Resolver({timeout: 500, tries: 1});
    resolver.setServers(['127.0.0.1:' + dnsPort]);
    const policyCases = [['dns-service.example', 3],
      ['dns-shared.example', 3, /RuleSet\(SKULL_Foreign\) using REJECT/],
      ['cdn.example', 2, /RuleSet\(SKULL_GamesDownloadCN\) using DIRECT/],
      ['office-cn.example', 2, /RuleSet\(SKULL_MicrosoftCN\) using DIRECT/],
      ['apple-cn.example', 2, /RuleSet\(SKULL_AppleCN\) using DIRECT/],
      ['apple-intl.example', 3, /RuleSet\(SKULL_Apple\) using REJECT/],
      ['login.example', 3, /RuleSet\(SKULL_Microsoft\) using REJECT/],
      ['cn-beijing.maas.qianwenaiapi.com', 2, /RuleSet\(SKULL_CustomDirect\) using DIRECT/],
      ['ap-southeast-1.maas.qianwenaiapi.com', 7, /RuleSet\(SKULL_ChinaAIInternational\) using REJECT/],
      ['bucket.oss-cn-hangzhou.aliyuncs.com', 2, /RuleSet\(SKULL_China\) using DIRECT/],
      ['bucket.oss-ap-southeast-1.aliyuncs.com', 3, /RuleSet\(SKULL_CustomProxy\) using REJECT/],
      ['bucket.cos.ap-shanghai.tencentcos.cn', 2, /RuleSet\(SKULL_China\) using DIRECT/],
      ['bucket.cos.ap-singapore.tencentcos.cn', 3, /RuleSet\(SKULL_CustomProxy\) using REJECT/],
      ['cdn.ibytedtos.com', 3, /RuleSet\(SKULL_CustomProxy\) using REJECT/],
      ['www.antdigital.com', 2, /RuleSet\(SKULL_CustomDirect\) using DIRECT/],
      ['nas.internal', 5, /RuleSet\(SKULL_Lan\) using DIRECT/],
      ['notebooklm.googleapis.com', 4, /RuleSet\(SKULL_Gemini\) using .*RouteMarker/],
      ['claude.site', 9, /RuleSet\(SKULL_Claude\) using REJECT/],
      ['sora.com', 8, /RuleSet\(SKULL_OpenAI\) using REJECT/],
      ['ntp.aliyun.com', 2, /RuleSet\(SKULL_CustomDirect\) using DIRECT/],
      ['0.cn.pool.ntp.org', 2, /DomainSuffix\(cn\.pool\.ntp\.org\) using DIRECT/],
      ['0.pool.ntp.org', 3, /RuleSet\(SKULL_Foreign\) using REJECT/, 123],
      ['dns.cdn.oaistatic.com', 8], ['nas.localdomain', 5], ['dns.probe.ai.google.dev', 4], ['dns.today.ai', 3], ['dns.larksuite.com', 3],
      ['dns.wise.com', 2], ['dns.router.lan', 5], [ipCheckDns, 6], [otherDns, 2], [aiDns, 7], [cnAIDns, 2],
      ['chat.qwen.ai', 7], ['ip.cn', 6], ['myip.ipip.net', 6], ['dns.gemini.google.com', 4], ['dns.gemini.google', 4],
      [localGemini, 5], [overlap, 8]];
    const checkRoute = (host, evidence, port = dstPort) => {
      // A previous connection to the same destination may have used a different selection.
      const start = log.length;
      return sendSocksUDP(sockets, inbound, host, port, () => eventually('UDP ' + host, child, () => log, () => {
        const lines = log.slice(start).split('\n').filter(line => line.includes('[UDP]') && line.includes('--> ' + host + ':' + port + ' '));
        assert.match(lines.join('\n'), evidence);
      }));
    };
    for (const [host, result, route, port] of policyCases) {
      // Leave these names out of hosts so DIRECT must use the production resolver selection.
      if (route) await checkRoute(host, route, port);
      await eventually('DNS ' + host, child, () => log, async () => {
        assert.deepEqual(await resolver.resolve4(host), ['127.0.0.' + result]);
      });
    }
    // SKULL_Lan has neither a cache nor a working HTTP origin in this process.
    const ptr = (...octets) => octets.reverse().join('.') + '.in-addr.arpa';
    const reverseCases = [
      [ptr(192, 168, 1, 7), 5],
      [ptr(172, 31, 0, 1), 5], [ptr(172, 32, 0, 1), 3],
      [ptr(100, 127, 0, 1), 5], [ptr(100, 128, 0, 1), 3],
      ['1.' + '0.'.repeat(29) + 'd.f.ip6.arpa', 5], // fd00::1
      ['1.' + '0.'.repeat(28) + '8.e.f.ip6.arpa', 5], // fe80::1
      ['1.' + '0.'.repeat(23) + '8.b.d.0.1.0.0.2.ip6.arpa', 3] // 2001:db8::1
    ];
    for (const [host, server] of reverseCases) {
      await queryType(dnsPort, host, 12);
      assertQueries(seen, host, 12, server);
    }
    for (const [host, evidence] of probes) await checkRoute(host, evidence);
    await checkRoute('127.0.0.2', /RuleSet\(SKULL_ChinaIP\) using DIRECT/);
    await checkRoute('unclassified.example', /match Match using REJECT/i, 123);
    assert.ok(!seen.some(q => q.host === 'unclassified.example'), 'IP matching triggered a DNS lookup');
    const select = (group, name) => request(endpoint + '/proxies/' + encodeURIComponent(group), {
      method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({name})
    });
    await select('游戏平台', 'DIRECT');
    await checkRoute('xboxlive.com', /RuleSet\(SKULL_Xbox\) using 游戏平台\[DIRECT\]/);
    // No hosts override: a manual DIRECT selection must still use the service DNS policy.
    await checkRoute('manual-game.example', /RuleSet\(SKULL_Xbox\) using 游戏平台\[DIRECT\]/);
    await eventually('manual game DNS', child, () => log, () => assertQueries(seen, 'manual-game.example', 1, 3));
    await select('游戏平台', '全球手动');
    await select('漏网之鱼', 'DIRECT');
    // Check the actual query count on a successful, cacheable A record. The TTL is 30 seconds.
    const manualHost = 'manual-direct.example';
    const manualLookups = () => seen.filter(q => q.host === manualHost && q.type === 1).map(q => q.server);
    assert.deepEqual(await resolver.resolve4(manualHost), ['127.0.0.3']);
    assert.deepEqual(manualLookups(), [3]);
    const directSink = await bindUDP(sockets, '127.0.0.3');
    const received = [];
    directSink.on('message', data => received.push(...data));
    await checkRoute(manualHost, /match Match using 漏网之鱼\[DIRECT\]/i, directSink.address().port);
    await eventually('manual DIRECT delivery', child, () => log, () => assert.deepEqual(received, [1]));
    assert.deepEqual(manualLookups(), [3], 'DIRECT must reuse the main resolver cache');
    await select('漏网之鱼', '国外流量');
    // A real UDP-capable adapter must deliver to the isolated proxy socket. No forwarding.
    await select('全球手动', 'SupportsUDP');
    await checkRoute('google-udp.example', /RuleSet\(SKULL_Google\) using Google\[SupportsUDP\]/);
    await eventually('UDP adapter delivered', child, () => log, () => assert.ok(proxyPackets > 0));
    await select('全球手动', 'NoUDP');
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
    const checkTCP = (target, evidence, start = 0) => eventually('TCP ' + target, child, () => log, () => {
      assert.match(log.slice(start).split('\n').filter(line => line.includes('[TCP]') && line.includes(target)).join('\n'), evidence);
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
    // With no cache and a failed download the Google rule still wins.
    const googleRoute = /RuleSet\(SKULL_Google\) using Google\[RouteMarker\]/;
    const blocked = /RuleSet\(SKULL_Ads\) using 广告拦截\[REJECT\]/;
    const checkAdTCP = evidence => {
      const start = log.length;
      return sendHttpConnect(inbound, 'ad-google.example', 443, target => checkTCP(target, evidence, start));
    };
    await checkAdTCP(googleRoute);
    setRulesAvailable();
    await request(endpoint + '/providers/rules/SKULL_Ads', {method: 'PUT'});
    await checkAdTCP(blocked);
    for (const host of ['ad-google.example', 'ad-cn.example', 'ad-foreign.example']) {
      await checkRoute(host, blocked, 443);
    }
    assert.deepEqual(await resolver.resolve4('ad-cn.example'), ['127.0.0.2']);
    assert.deepEqual(await resolver.resolve4('ad-google.example'), ['127.0.0.3']);
    await select('广告拦截', 'PASS');
    await checkAdTCP(googleRoute);
    await checkRoute('ad-google.example', googleRoute, 443);
    await checkRoute('ad-cn.example', /RuleSet\(SKULL_China\) using DIRECT/, 443);
    await select('国外流量', '全球手动');
    await checkRoute('ad-foreign.example', /RuleSet\(SKULL_Foreign\) using 国外流量\[RouteMarker\]/, 443);
    await select('国外流量', '自动选择');
    await select('广告拦截', 'REJECT');
    await checkAdTCP(blocked);
    await checkRoute('ad-cn.example', blocked, 443);
    await request(endpoint + '/providers/rules/SKULL_CustomDirect', {method: 'PUT'});
    await checkRoute('next.example', /RuleSet\(SKULL_CustomDirect\) using DIRECT/);
    await request(endpoint + '/providers/rules/SKULL_CustomProxy', {method: 'PUT'});
    await checkRoute('new-proxy.example', /RuleSet\(SKULL_CustomProxy\) using REJECT/);
    await checkRoute('fresh.today.ai', /DomainSuffix\(today\.ai\) using REJECT/);
    // Successful refreshes replace the embedded fallback snapshots instead of merging with them.
    await checkRoute('after-refresh.16688.store', /match Match using REJECT/i);
    await checkRoute('after-refresh.qoder.com', /match Match using REJECT/i);
    for (const [host, server] of [['next.example', 2], ['new-proxy.example', 3], ['after-refresh.16688.store', 3]]) {
      assert.deepEqual(await resolver.resolve4(host), ['127.0.0.' + server]);
      assertQueries(seen, host, 1, server);
    }
    for (const [host, result] of policyCases) assertQueries(seen, host, 1, result);
  } finally {
    if (child) await stop(child, closed);
    for (const socket of sockets) socket.close();
    fs.writeFileSync(path.join(directory, 'routing.log'), log);
  }
}

async function fakeIpRuntime(script, directory, origin, tools) {
  const {binary, fullConfig, eventually, stop} = tools;
  const output = execute(script, {proxies: [node('日本01')], dns: {'fake-ip-filter': ['+.airport.example', 'rule-set:SKULL_Ads']}});
  const out = fullConfig(output, directory, origin);
  const peers = new Set();
  let proxy;
  fs.writeFileSync(out['rule-providers'].SKULL_FakeIPFilter.path, 'provider-bypass.example\n');
  // A stale blacklist entry must not turn the generated connection rule into a DNS exclusion.
  fs.writeFileSync(out['rule-providers'].SKULL_Ads.path, 'ad-fake.example\n');
  const sockets = [];
  let child;
  let closed;
  let log = '';
  try {
    const seen = [];
    const [domestic, lan, bootstrap, nodeDns] = await Promise.all([13, 14, 15, 16].map(n => dnsResponder(n, sockets, seen)));
    proxy = await dnsProxy(seen, peers);
    const port = proxy.address().port;
    out.proxies = [{name: '日本01', type: 'http', server: '127.0.0.1', port}];
    const [dnsPort] = await corePorts(1);
    const upstream = `tcp://127.0.0.1:${port}`;
    fs.writeFileSync(out['rule-providers'].SKULL_Lan.path, output['rule-providers'].SKULL_Lan.payload.join('\n') + '\n');
    fs.writeFileSync(out['rule-providers'].SKULL_China.path, '+.airport.example\ncn.ntp.org.cn\n');
    fs.writeFileSync(out['rule-providers'].SKULL_Google.path, '+.service.airport.example\n');
    for (const [key, urls] of Object.entries(out.dns['nameserver-policy'])) {
      const tag = urls[0].split('#')[1];
      out.dns['nameserver-policy'][key] = [urls[0] === 'system' ? lan + '#DIRECT'
        : (tag === 'DIRECT' ? domestic : upstream) + '#' + tag];
    }
    assert.equal(out.dns['enhanced-mode'], 'fake-ip');
    assert.equal(out.dns['fake-ip-filter-mode'], 'blacklist');
    assert.equal(out.dns['respect-rules'], true);
    Object.assign(out.dns, {listen: '127.0.0.1:' + dnsPort,
      nameserver: [upstream + '#国外流量'], 'default-nameserver': [bootstrap],
      'proxy-server-nameserver': [nodeDns + '#DIRECT']});
    // Disable health checks; only the loopback DNS proxy should see this profile's traffic.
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
    await eventually('fake-ip DNS ready', child, () => log, () => dnsReady(log, dnsPort));
    const resolver = new Resolver({timeout: 500, tries: 1});
    resolver.setServers(['127.0.0.1:' + dnsPort]);
    for (const [host, expected] of [['fresh.example', /^198\.18\./], ['ad-fake.example', /^198\.18\./],
      ['gateway.lan', '127.0.0.14'], ['nas.home.arpa', '127.0.0.14'], ['host.localdomain', '127.0.0.14'], ['nas.internal', '127.0.0.14'],
      ['localhost.sec.qq.com', '127.0.0.14'], ['localhost.weixin.qq.com', '127.0.0.14'], ['localhost.work.weixin.qq.com', '127.0.0.14'],
      ['cn.ntp.org.cn', '127.0.0.13'], ['0.cn.pool.ntp.org', '127.0.0.13'], ['0.pool.ntp.org', '127.0.0.12'],
      ['time.test.org', '127.0.0.12'], ['ntp.test.org', '127.0.0.12'],
      ['node.airport.example', '127.0.0.13'], ['service.airport.example', '127.0.0.12'],
      ['provider-bypass.example', '127.0.0.12'], ['not-provider-bypass.example', /^198\.18\./]]) {
      await eventually('Fake-IP ' + host, child, () => log, async () => {
        const addresses = await resolver.resolve4(host);
        assert.equal(addresses.length, 1);
        if (expected instanceof RegExp) assert.match(addresses[0], expected);
        else assert.equal(addresses[0], expected);
      });
    }
    // This name is also in the broad China set. A failing service resolver must fail closed.
    await queryType(dnsPort, failedLookup, 1, 2);
    for (const type of [28, 64, 65]) {
      for (const host of ['fresh.example', 'service.airport.example', 'node.airport.example']) {
        await queryType(dnsPort, host, type);
      }
    }
    for (const [host, server] of [['service.airport.example', 12], ['node.airport.example', 13], ['fresh.example', null]]) {
      for (const type of [1, 64, 65]) assertQueries(seen, host, type, server);
      assertQueries(seen, host, 28, null);
    }
    assertQueries(seen, 'gateway.lan', 1, 14);
    assertQueries(seen, failedLookup, 1, 12);
    assert.ok(!seen.some(q => q.server === 15 || q.server === 16), 'business DNS sent to bootstrap or node resolver');
    console.log('Fake-IP DNS: tagged loopback CONNECT and forbidden resolver checks passed for A/AAAA/SVCB/HTTPS');
  } finally {
    for (const peer of peers) peer.destroy();
    if (proxy) proxy.close();
    if (child) await stop(child, closed);
    for (const socket of sockets) socket.close();
    fs.writeFileSync(path.join(directory, 'fake-ip.log'), log);
  }
}

function adRuleset(binary, directory, host) {
  const source = path.join(directory, host + '.list');
  const target = path.join(directory, host + '.mrs');
  fs.writeFileSync(source, host + '\n');
  execFileSync(binary, ['convert-ruleset', 'domain', 'text', source, target],
    {cwd: directory, timeout: 10000, killSignal: 'SIGKILL'});
  return fs.readFileSync(target);
}

async function offlineFallbackRuntime(script, directory, origin, cachedAds, tools) {
  const {binary, fullConfig, request, eventually, stop} = tools;
  const output = execute(script, {proxies: [node('NoUDP', {server: '127.0.0.1', port: 1, udp: false})]});
  const out = fullConfig(output, directory, origin);
  out.mode = 'rule';
  // Existing private hosts override: no-resolve must not erase an address already present.
  out.hosts = {'local.today.ai': '127.0.0.1'};
  for (const name of ['SKULL_LanIP', 'SKULL_China', 'SKULL_CustomDirect', 'SKULL_Ads']) {
    out['rule-providers'][name] = {...output['rule-providers'][name],
      url: origin + '/' + name, path: path.join(directory, name + '.cache'), proxy: 'DIRECT'};
  }
  // A still-valid cache from the older list includes all Qianwen regions as direct.
  fs.writeFileSync(out['rule-providers'].SKULL_CustomDirect.path, 'cached.example\n+.qianwenaiapi.com\n');
  const ads = out['rule-providers'].SKULL_Ads;
  ads.url = origin + '/cached-ads.mrs';
  cachedAds.body = null;
  const cached = adRuleset(binary, directory, 'cached-ad.example');
  const replacement = adRuleset(binary, directory, 'replacement-ad.example');
  fs.writeFileSync(ads.path, cached);
  const sockets = [];
  let child;
  let closed;
  let log = '';
  try {
    const sink = await bindUDP(sockets);
    const dstPort = sink.address().port;
    const [domestic, foreign] = await Promise.all([2, 3].map(n => dnsResponder(n, sockets)));
    const second = await bindUDP(sockets);
    const [inbound, dnsPort, controller] = await corePorts(3);
    out['external-controller'] = '127.0.0.1:' + controller;
    out['mixed-port'] = inbound;
    if (script === SCRIPTS[0]) {
      out.dns['nameserver-policy'] = Object.fromEntries(Object.entries(out.dns['nameserver-policy'])
        .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    }
    for (const [key, upstreams] of Object.entries(out.dns['nameserver-policy'])) {
      out.dns['nameserver-policy'][key] = [upstreams[0].endsWith('#DIRECT') ? domestic : foreign];
    }
    Object.assign(out.dns, {listen: '127.0.0.1:' + dnsPort, 'enhanced-mode': 'redir-host', 'respect-rules': false,
      nameserver: [foreign], 'default-nameserver': [domestic],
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
      dnsReady(log, dnsPort);
      assert.match(log, /initial rule provider SKULL_LanIP error/i);
      assert.match(log, /initial rule provider SKULL_China error/i);
    });
    const resolver = new Resolver({timeout: 500, tries: 1});
    resolver.setServers(['127.0.0.1:' + dnsPort]);
    for (const [host, expected] of [
      ['offline-fallback.cn', '127.0.0.2'],
      ['offline-fallback.xn--fiqs8s', '127.0.0.2'],
      ['offline-fallback.xn--fiqz9s', '127.0.0.2'],
      ['www.baidu.com', '127.0.0.2'],
      ['qzs.gdtimg.com', '127.0.0.2'],
      ['w.cnzz.com', '127.0.0.2'],
      ['pangolin.snssdk.com', '127.0.0.2'],
      ['cached.example', '127.0.0.2'],
      ['cn-beijing.maas.qianwenaiapi.com', '127.0.0.2'],
      ['us-east-1.maas.qianwenaiapi.com', '127.0.0.3'],
      ['ip.cn', '127.0.0.3'],
      ['offline-fallback.example', '127.0.0.3']
    ]) {
      await eventually('offline DNS ' + host, child, () => log, async () => {
        assert.deepEqual(await resolver.resolve4(host), [expected]);
      });
    }
    const received = [];
    sink.on('message', () => received.push('first'));
    second.on('message', () => received.push('second'));
    await sendSocksUDP(sockets, inbound, '127.0.0.1', dstPort, async send => {
      await eventually('offline SKULL_LanIP UDP', child, () => log, () => {
        assert.match(log.split('\n').filter(line => line.includes('127.0.0.1:' + dstPort)).join('\n'),
          /RuleSet\(SKULL_LanIP\) using DIRECT/);
        assert.ok(received.includes('first'));
      });
      // Same SOCKS UDP association, distinct loopback targets. Observe rather than assume a fresh match.
      await send('127.0.0.1', second.address().port);
      await eventually('reused LAN UDP association', child, () => log, () => assert.ok(received.includes('second')));
      console.log('Second LAN destination has separate route log:', log.includes('--> 127.0.0.1:' + second.address().port));
    });
    await sendSocksUDP(sockets, inbound, 'local.today.ai', dstPort, () => eventually('private hosts precedence', child, () => log, () => {
      assert.match(log.split('\n').filter(line => line.includes('local.today.ai:' + dstPort)).join('\n'),
        /RuleSet\(SKULL_LanIP\) using DIRECT/);
    }));
    const checkBlocked = async host => {
      const start = log.length;
      const check = network => eventually(network + ' ' + host, child, () => log, () => {
        const lines = log.slice(start).split('\n').filter(line =>
          line.includes('[' + network + ']') && line.includes('--> ' + host + ':' + dstPort + ' '));
        assert.match(lines.join('\n'), /RuleSet\(SKULL_Ads\) using 广告拦截\[REJECT\]/);
      });
      await sendSocksUDP(sockets, inbound, host, dstPort, () => check('UDP'));
      await sendHttpConnect(inbound, host, dstPort, () => check('TCP'));
    };
    const providers = 'http://' + out['external-controller'] + '/providers/rules';
    const refresh = providers + '/SKULL_Ads';
    await checkBlocked('cached-ad.example');
    // Both errors surface as 503 on the controller. Verify each PUT reached our origin.
    for (const [label, body] of [['HTTP 404', null], ['truncated MRS', replacement.subarray(0, 4)]]) {
      const before = cachedAds.requests;
      cachedAds.body = body;
      await assert.rejects(request(refresh, {method: 'PUT'}), /HTTP 503/, label);
      assert.ok(cachedAds.requests > before, label + ': no download attempt');
      assert.deepEqual(fs.readFileSync(ads.path), cached, label + ': cache changed');
      await checkBlocked('cached-ad.example');
    }
    cachedAds.body = replacement;
    await request(refresh, {method: 'PUT'});
    assert.deepEqual(fs.readFileSync(ads.path), replacement);
    assert.equal((await request(providers)).providers.SKULL_Ads.ruleCount, 1, 'replacement merged with old rules');
    await checkBlocked('replacement-ad.example');
    const overseas = 'us-east-1.maas.qianwenaiapi.com';
    await sendSocksUDP(sockets, inbound, overseas, dstPort, () => eventually('cached direct precedence', child, () => log, () => {
      assert.match(log.split('\n').filter(line => line.includes(overseas + ':' + dstPort)).join('\n'),
        /RuleSet\(SKULL_ChinaAIInternational\) using REJECT/);
    }));
  } finally {
    if (child) await stop(child, closed);
    for (const socket of sockets) socket.close();
    fs.writeFileSync(path.join(directory, 'offline.log'), log);
  }
}

// The upstream audit passes the ordinary HTTPS rules in script order. Even DIRECT
// is represented by a selector ending at a local reject marker, with DNS disabled.
async function upstreamRuntime(client, cases, directory, tools) {
  const {binary, request, eventually, stop, runCheck} = tools;
  const [inbound, controller] = await corePorts(2);
  const providers = {};
  for (const [name, [, behavior]] of Object.entries(client.mrs)) {
    providers[name] = {type: 'file', behavior, format: 'mrs', path: path.join(directory, name + '.mrs')};
  }
  for (const [name, payload] of Object.entries(client.local)) {
    providers[name] = {type: 'inline', behavior: 'domain', format: 'text', payload};
  }
  const targets = new Set();
  const rules = client.rules.map(rule => {
    const fields = rule.split(',');
    const index = fields.at(-1) === 'no-resolve' ? fields.length - 2 : fields.length - 1;
    const name = 'Audit-' + fields[index];
    targets.add(name);
    fields[index] = name;
    return fields.join(',');
  });
  const config = {
    mode: 'rule', 'log-level': 'info', 'find-process-mode': 'off', 'geo-auto-update': false,
    'bind-address': '127.0.0.1', 'allow-lan': false, 'mixed-port': inbound,
    'external-controller': '127.0.0.1:' + controller, dns: {enable: false}, tun: {enable: false}, ntp: {enable: false},
    proxies: [{name: 'RouteMarker', type: 'reject'}],
    'proxy-groups': [...targets].map(name => ({name, type: 'select', proxies: ['RouteMarker']})),
    'rule-providers': providers, rules
  };
  const configPath = path.join(directory, client.script + '.json');
  fs.writeFileSync(configPath, JSON.stringify(config));
  await runCheck(configPath, directory);
  const child = spawn(binary, ['-d', directory, '-f', configPath], {stdio: ['ignore', 'pipe', 'pipe']});
  const closed = once(child, 'close');
  let log = '';
  child.stdout.on('data', data => { log += data; });
  child.stderr.on('data', data => { log += data; });
  try {
    await eventually('MRS providers ready', child, () => log, async () => {
      const result = await request('http://127.0.0.1:' + controller + '/providers/rules');
      for (const name of Object.keys(client.mrs)) assert.ok(result.providers[name]?.ruleCount > 0, name);
    });
    let checked = 0;
    for (const [expected, , hosts] of cases) {
      for (const host of hosts) {
        const start = log.length;
        await sendHttpConnect(inbound, host, 443, async target => {
          const line = await eventually('MRS route ' + host, child, () => log, () => {
            const route = log.slice(start).split('\n').find(row => row.includes('[TCP]') && row.includes(target + ' ') && row.includes(' using '));
            assert.ok(route, 'waiting for route marker');
            return route;
          });
          assert.ok(line.includes(' using Audit-' + expected + '[RouteMarker]'), client.script + ' expected ' + expected + ': ' + line);
        });
        checked += 1;
      }
    }
    assert.ok(checked > 0);
    console.log(client.script + ': verified ' + checked + ' HTTPS routes against the downloaded MRS files');
  } finally {
    await stop(child, closed);
    fs.writeFileSync(path.join(directory, client.script + '.log'), log);
  }
}
module.exports = {routingRuntime, fakeIpRuntime, offlineFallbackRuntime, upstreamRuntime};
