'use strict';
// Isolated Mihomo startup checks. The HTTP adapter terminates on the fixture itself.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout: delay} = require('node:timers/promises');
const {execute} = require('./helpers');

async function check(script, directory, origin, tools, enable, same) {
  const {binary, fullConfig, reservePort, request, eventually, stop} = tools;
  const requests = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => res.writeHead(400).end());
  // No forwarding. Accept a single HEAD inside a CONNECT to this fixture's own address.
  server.on('connect', (req, socket, head) => {
    socket.on('error', () => {});
    if (req.url !== '127.0.0.1:' + server.address().port || head.length) return socket.destroy();
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.setTimeout(3000, () => socket.destroy());
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    let headers = '';
    socket.on('data', data => {
      headers += data.toString('ascii');
      if (headers.length > 8192) return socket.destroy();
      if (!headers.includes('\r\n\r\n')) return;
      const match = /^HEAD \/(group|provider) HTTP\/1\.1\r\n/.exec(headers);
      if (!match) return socket.destroy();
      requests.push(match[1]);
      socket.end('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n');
    });
  });
  let child;
  let closed;
  let log = '';
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    const base = 'http://127.0.0.1:' + port;
    const health = {enable, url: base + (same ? '/group' : '/provider'), interval: 600, lazy: false};
    const proxy = {name: '日本01', type: 'http', server: '127.0.0.1', port};
    const output = execute(script, {'proxy-providers': {p: {type: 'inline', payload: [proxy], 'health-check': health}}});
    assert.deepEqual(output['proxy-providers'].p['health-check'], health);
    const out = fullConfig(output, directory, origin);
    out['proxy-providers'].p['health-check'] = output['proxy-providers'].p['health-check'];
    const controller = '127.0.0.1:' + await reservePort();
    out['external-controller'] = controller;
    out['unified-delay'] = false; // one HEAD per measurement
    out.dns = {enable: false};
    out.rules = ['MATCH,REJECT'];
    delete out['rule-providers'];
    for (const group of out['proxy-groups']) {
      if (group.type === 'url-test') group.url = base + '/group';
    }
    const configPath = path.join(directory, 'health.json');
    fs.writeFileSync(configPath, JSON.stringify(out, null, 2));
    child = spawn(binary, ['-d', directory, '-f', configPath], {stdio: ['ignore', 'pipe', 'pipe']});
    child.stdout.on('data', data => { log += data; });
    child.stderr.on('data', data => { log += data; });
    closed = once(child, 'close');
    const expected = same ? (enable ? ['group'] : []) : ['group', 'provider'];
    await eventually('URLTest initialization', child, () => log, async () => {
      const {proxies} = await request(`http://${controller}/proxies`);
      for (const name of ['自动选择', '日本自动']) {
        assert.equal(proxies[name].type, 'URLTest');
        assert.deepEqual(proxies[name].all, ['日本01']);
        assert.equal(proxies[name].now, '日本01');
      }
      assert.ok(requests.length >= expected.length);
    });
    // Observe a bounded startup window in each case, including the disabled control.
    await delay(1000);
    assert.equal(child.exitCode, null);
    assert.equal(child.signalCode, null);
    console.log('HEALTH_STARTUP ' + JSON.stringify({script, enable, same, requests}));
    assert.deepEqual([...requests].sort(), expected);
  } finally {
    try {
      if (child) await stop(child, closed);
    } finally {
      for (const socket of sockets) socket.destroy();
      if (server.listening) await new Promise(resolve => server.close(resolve));
      fs.writeFileSync(path.join(directory, 'health.log'), log + '\n' + JSON.stringify(requests));
    }
  }
}

async function healthRuntime(script, directory, origin, tools) {
  assert.ok(process.env.CI, 'Health checks run only in the isolated core job');
  for (const [label, enable, same] of [['enabled', true, true], ['disabled', false, true], ['extra', false, false]]) {
    const target = path.join(directory, label);
    fs.mkdirSync(target);
    await check(script, target, origin, tools, enable, same);
  }
}
module.exports = {healthRuntime};
