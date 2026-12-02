// Uçtan uca test için Ollama taklidi: her sohbete aynı sabit yanıtı akışla döner, araç çağırmaz.
import http from 'node:http';

const MODEL = 'fake:latest';

/** @param {string} reply */
export function startFakeOllama(reply) {
  /** @type {string[]} */
  const requests = [];
  const json = (res, body) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const server = http.createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0];
    requests.push(`${req.method} ${path}`);
    req.resume();
    req.on('end', () => {
      if (path === '/api/version') return json(res, { version: '0.0.0' });
      if (path === '/api/tags') return json(res, { models: [{ name: MODEL, model: MODEL, size: 1, details: {} }] });
      if (path === '/api/ps') return json(res, { models: [] });
      if (path === '/api/show') return json(res, { model_info: { 'fake.context_length': 8192 }, capabilities: ['completion', 'tools'] });
      if (path === '/api/chat') {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write(JSON.stringify({ model: MODEL, message: { role: 'assistant', content: reply }, done: false }) + '\n');
        res.end(
          JSON.stringify({ model: MODEL, message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 10, eval_count: 2 }) +
            '\n',
        );
        return;
      }
      json(res, {});
    });
  });
  return new Promise(resolve =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: /** @type {import('node:net').AddressInfo} */ (server.address()).port,
        requests,
        close: () => new Promise(done => server.close(() => done(undefined))),
      }),
    ),
  );
}
