// Run: node --test plugins/browser-extension/panghusec-browser-extension/tests/api.test.cjs
// 校验 lib/api.js 与后端真实路由的契约：路径、方法、请求体字段、SSE 解析。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const http = require('node:http');
const path = require('node:path');
const root = path.join(__dirname, '..');

function loadApi() {
  const ctx = vm.createContext({ fetch, AbortController, TextDecoder });
  vm.runInContext(fs.readFileSync(path.join(root, 'lib/api.js'), 'utf8'), ctx);
  return ctx;
}

async function withServer(handler, fn) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({
      method: req.method,
      url: req.url,
      authorization: req.headers.authorization,
      data: body ? JSON.parse(body) : null,
    });
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await fn(`http://127.0.0.1:${server.address().port}`, requests);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('catalog calls hit real routes and normalize labels', async () => {
  const ctx = loadApi();
  await withServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/api/projects')) {
      res.end(JSON.stringify({
        projects: [
          { id: 'p1', name: '项目甲', status: 'active' },
          { id: 'p2', name: '旧项目', status: 'archived' },
          { name: '无 id 应跳过' },
        ],
      }));
    } else if (req.url === '/api/roles') {
      res.end(JSON.stringify({
        roles: [
          { name: '默认', enabled: true },
          { name: '渗透', enabled: true },
          { name: '停用', enabled: false },
        ],
      }));
    } else {
      res.writeHead(404).end('{}');
    }
  }, async (base, requests) => {
    const projects = JSON.parse(JSON.stringify(await ctx.fetchProjects(base, 'tok')));
    assert.deepEqual(projects, [
      { id: '', label: '（不关联项目）' },
      { id: 'p1', label: '项目甲' },
      { id: 'p2', label: '旧项目［已归档］' },
    ]);
    const roles = JSON.parse(JSON.stringify(await ctx.fetchRoles(base, 'tok')));
    assert.deepEqual(roles, [
      { id: '', label: '默认角色' },
      { id: '渗透', label: '渗透' },
    ]);
    assert.equal(requests[0].url, '/api/projects?limit=500');
    assert.equal(requests[1].url, '/api/roles');
    assert.ok(requests.every((r) => r.authorization === 'Bearer tok'));
  });
});

test('streamTest posts ChatRequest fields and parses SSE frames', async () => {
  const ctx = loadApi();
  await withServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': heartbeat comment\r\n\r\n');
    res.write('data: {"type":"conversation","message":"","conversationId":"c-1"}\r\n\r\n');
    res.write('data: {"type":"progress","message":"正在思考"}\n\n');
    res.write('data: {"type":"response_delta","message":"结论"}\n\n');
    res.end('data: {"type":"done","message":""}\n\n');
  }, async (base, requests) => {
    const events = [];
    let done = 0;
    await ctx.streamTest(base, 'tok',
      { message: '测这个端点', role: '渗透', projectId: 'p1', agentMode: 'plan_execute' },
      {
        onEvent: (type, message) => events.push([type, message]),
        onDone: () => { done += 1; },
      });
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].url, '/api/multi-agent/stream');
    assert.deepEqual(requests[0].data, {
      message: '测这个端点',
      projectId: 'p1',
      role: '渗透',
      orchestration: 'plan_execute',
    });
    assert.deepEqual(events, [
      ['conversation', ''],
      ['progress', '正在思考'],
      ['response_delta', '结论'],
      ['done', ''],
    ]);
    assert.equal(done, 1);
  });
});

test('single mode omits orchestration and empty optionals', async () => {
  const ctx = loadApi();
  await withServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: {"type":"done","message":""}\n\n');
  }, async (base, requests) => {
    await ctx.streamTest(base, 'tok',
      { message: 'm', role: '', projectId: '', agentMode: 'single' },
      { onEvent() {}, onDone() {} });
    assert.equal(requests[0].url, '/api/agent/stream');
    assert.deepEqual(requests[0].data, { message: 'm' });
  });
});

test('cancel and evidence import use registered routes and fields', async () => {
  const ctx = loadApi();
  await withServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/evidence/import') {
      res.writeHead(201).end(JSON.stringify({ evidence_id: 'ev-1' }));
    } else {
      res.end(JSON.stringify({ status: 'cancelling' }));
    }
  }, async (base, requests) => {
    await ctx.cancelByConversationId(base, 'tok', 'c-9');
    const saved = await ctx.importEvidence(base, 'tok', {
      source: 'browser_extension', method: 'GET', url: 'https://example.com/',
    });
    assert.equal(saved.evidence_id, 'ev-1');
    assert.deepEqual(requests.map((r) => [r.method, r.url]), [
      ['POST', '/api/agent-loop/cancel'],
      ['POST', '/api/evidence/import'],
    ]);
    assert.deepEqual(requests[0].data, { conversationId: 'c-9' });
    assert.equal(requests[1].data.source, 'browser_extension');
  });
});

test('http errors carry status and backend error text', async () => {
  const ctx = loadApi();
  await withServer((req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ error: 'invalid username or password' }));
  }, async (base) => {
    await assert.rejects(
      ctx.validateTokenSession(base, 'bad'),
      (err) => err.status === 401 && /invalid username/.test(err.message));
  });
});
