/**
 * Launch a disposable Sails app on loopback (in-memory datastore, no bootstrap)
 * and test the installed MCP preview with CSRF still enabled. Never uses a
 * deployed server, credentials, or an existing game's database.
 */
const assert = require('node:assert/strict');
const net = require('node:net');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

async function testMode(enabled) {
  const socket = net.createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  process.env.STACKOVERBOARD_MCP_PREVIEW = enabled ? 'true' : 'false';
  process.env.STACKOVERBOARD_MCP_HOST = '127.0.0.1:' + port;
  const app = new (require('sails').Sails)();
  await new Promise((resolve, reject) => app.lift({
    appPath: path.resolve(__dirname, '..'),
    environment: 'test',
    host: '127.0.0.1',
    port,
    log: { level: 'error' },
    hooks: { grunt: false, sockets: false, apianalytics: false },
    security: { csrf: true },
    datastores: { default: { adapter: 'sails-disk', inMemoryOnly: true } },
    models: { migrate: 'drop' },
    bootstrap: (done) => done(),
  }, (err) => err ? reject(err) : resolve()));

  const base = 'http://127.0.0.1:' + port;
  let id = 0;
  async function rpc(endpoint, method, params, extraHeaders) {
    const response = await fetch(base + endpoint, {
      method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, extraHeaders || {}),
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params: params || {} }),
    });
    return response;
  }
  async function parseBody(response) {
    if ((response.headers.get('content-type') || '').includes('text/event-stream')) {
      const text = await response.text();
      const data = text.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)));
      assert.equal(data.length, 1, text);
      return data[0];
    }
    return response.json();
  }
  async function result(endpoint, method, params) {
    const response = await rpc(endpoint, method, params);
    assert.equal(response.status, 200, await response.clone().text());
    const body = await parseBody(response);
    assert.ok(!body.error, JSON.stringify(body));
    return body.result;
  }

  try {
    // Run the original question suite against this disposable loopback app.
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(__dirname, 'mcp-questions.test.js')], {
        stdio: 'inherit', env: Object.assign({}, process.env, { MCP_BASE: base }),
      });
      child.once('error', reject);
      child.once('exit', (code) => code === 0 ? resolve() : reject(new Error('Legacy question suite exited ' + code)));
    });
    const legacy = await result('/mcp', 'tools/list');
    const safe = await result('/mcp/safe', 'tools/list');
    assert.ok(legacy.tools.some((x) => x.name === 'saveGame'));
    assert.ok(safe.tools.some((x) => x.name === 'getWorldFacts'));
    assert.ok(safe.tools.every((x) => x.annotations.readOnlyHint));
    assert.ok(!safe.tools.some((x) => x.name === 'saveGame'));
    const blocked = await fetch(base + '/api/v1/game/start-game', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(blocked.status, 403, 'ordinary game write must still require CSRF');
    const legacyRead = await result('/mcp/safe', 'tools/call', { name: 'getLore', arguments: {} });
    assert.ok(!legacyRead.isError, JSON.stringify(legacyRead));
    assert.ok(legacyRead.structuredContent.story);

    const savesBeforePreview = await Save.count();
    if (!enabled) {
      assert.ok(!(await rpc('/mcp/public', 'tools/list')).ok, 'new endpoint is off by default');
      console.log('PASS: legacy endpoints work and preview is absent by default');
      return;
    }

    const newTools = await result('/mcp/public', 'tools/list');
    assert.deepEqual(newTools.tools.map((x) => x.name).sort(), ['getLevels', 'getLore', 'getWorldFacts']);
    assert.ok(newTools.tools.every((x) => x.annotations.readOnlyHint && x.annotations.destructiveHint === false));
    const read = await result('/mcp/public', 'tools/call', { name: 'getLore', arguments: {} });
    assert.ok(!read.isError, JSON.stringify(read));
    assert.deepEqual(JSON.parse(read.content[0].text), legacyRead.structuredContent);
    const args = { key: 'glass' };
    const levels = await result('/mcp/public', 'tools/call', { name: 'getLevels', arguments: args });
    assert.ok(!levels.isError, JSON.stringify(levels));
    assert.equal(JSON.parse(levels.content[0].text).levels[0].key, args.key);
    const facts = await result('/mcp/public', 'tools/call', { name: 'getWorldFacts', arguments: { limit: 1 } });
    assert.ok(!facts.isError, JSON.stringify(facts));
    assert.equal(JSON.parse(facts.content[0].text).returned, 1);
    const forbidden = await rpc('/mcp/public', 'tools/call', { name: 'saveGame', arguments: {} });
    const forbiddenBody = await parseBody(forbidden);
    assert.ok(forbiddenBody.error || (forbiddenBody.result && forbiddenBody.result.isError));
    assert.equal((await rpc('/mcp/public', 'tools/list', {}, { origin: 'https://untrusted.invalid' })).status, 403);
    const wrongHost = await new Promise((resolve, reject) => {
      const request = require('node:http').request(base + '/mcp/public', { method: 'POST', headers: { host: 'untrusted.invalid', 'content-type': 'application/json', accept: 'application/json, text/event-stream' } }, (res) => { res.resume(); resolve(res.statusCode); });
      request.on('error', reject);
      request.end(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list' }));
    });
    assert.equal(wrongHost, 403);
    // The internal action route is not a public bypass even if someone knows it.
    const internal = Object.keys(app.config.routes).find((route) => route.startsWith('POST /__sails_mcp_'));
    assert.ok(internal);
    assert.equal((await fetch(base + internal.slice(5), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 404);
    assert.equal(await Save.count(), savesBeforePreview);
    console.log('PASS: opt-in preview exposes only 3 public reads, preserves old endpoints and CSRF, rejects writes and invalid origin/host/private path');
  } finally {
    await new Promise((resolve) => app.lower(resolve));
  }
}

if (process.argv[2]) {
  testMode(process.argv[2] === 'enabled').catch((err) => { console.error(err); process.exit(1); });
} else {
  for (let mode of ['disabled', 'enabled']) {
    const result = spawnSync(process.execPath, [__filename, mode], {
      stdio: 'inherit',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NODE_ENV: 'test' },
      timeout: 60000,
    });
    if (result.error) { throw result.error; }
    if (result.status !== 0) { process.exit(result.status || 1); }
  }
}
