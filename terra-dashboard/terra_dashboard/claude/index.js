// The bridge between the Claude app and the dashboard. Claude starts it and talks to
// it over standard input and output (the Model Context Protocol, one JSON message on
// each line). It passes what Claude asks to the dashboard on this computer and holds
// no numbers and no keys of its own.
'use strict';

const fs = require('fs');
const http = require('http');
const path = require('path');

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05', '2024-10-07'];
const CUT = 'الربط مع لوحة تيرا ستور مقطوع. افتح اللوحة، ومن «الربط والإعدادات» اضغط «اربط Claude».';
const CLOSED = 'لوحة تيرا ستور مقفولة. افتحها من أيقونة سطح المكتب واسأل تاني.';
const packed = JSON.parse(fs.readFileSync(path.join(__dirname, 'tools.json'), 'utf8'));

// Read again for every question, because the owner can cut the link at any moment.
function link() {
  try {
    const found = JSON.parse(fs.readFileSync(process.env.TERRA_LINK, 'utf8'));
    return found.address && found.word ? found : null;
  } catch (error) {
    return null;
  }
}

function send(what, content, seconds) {
  return new Promise((resolve, reject) => {
    const to = link();
    if (!to) return reject(new Error(CUT));
    const body = Buffer.from(JSON.stringify(content), 'utf8');
    const call = http.request(new URL(`/bridge/${what}`, to.address), {
      method: 'POST', agent: false, timeout: seconds * 1000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, 'X-Terra-Link': to.word },
    }, (answer) => {
      const parts = [];
      answer.on('data', (part) => parts.push(part));
      answer.on('error', () => reject(new Error(CLOSED)));
      answer.on('end', () => {
        if (answer.statusCode === 403) return reject(new Error(CUT));
        try {
          const found = JSON.parse(Buffer.concat(parts).toString('utf8'));
          return answer.statusCode === 200 ? resolve(found) : reject(new Error('اللوحة مقدرتش ترد. حدّثها من ملف التثبيت وجرّب تاني.'));
        } catch (error) {
          return reject(new Error(CLOSED));
        }
      });
    });
    call.on('timeout', () => call.destroy(new Error('timeout')));
    call.on('error', () => reject(new Error(CLOSED)));
    return call.end(body);
  });
}

// What the dashboard can do today. When it is closed, what it could do when this was made.
async function known() {
  try { return await send('tools', {}, 3); } catch (error) { return packed; }
}

const METHODS = {
  async initialize(given) {
    const asked = given.protocolVersion;
    return {
      protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0], capabilities: { tools: {} },
      serverInfo: { name: 'terra-dashboard', title: 'لوحة تيرا ستور', version: packed.version }, instructions: (await known()).instructions,
    };
  },
  async ping() { return {}; },
  async 'tools/list'() { return { tools: (await known()).tools }; },
  async 'tools/call'(given) {
    try {
      const found = await send('call', { name: given.name, arguments: given.arguments || {} }, 240);
      return { content: [{ type: 'text', text: found.text }], isError: !found.ok };
    } catch (error) {
      return { content: [{ type: 'text', text: error.message }], isError: true };
    }
  },
};

function say(content) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...content })}\n`);
}

async function take(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch (error) {
    return say({ id: null, error: { code: -32700, message: 'Parse error' } });
  }
  const { id, method, params } = message;
  if (id === undefined || id === null || !method) return undefined; // a notice, which wants no answer
  if (!Object.prototype.hasOwnProperty.call(METHODS, method)) return say({ id, error: { code: -32601, message: 'Method not found' } });
  try {
    return say({ id, result: await METHODS[method](params || {}) });
  } catch (error) {
    return say({ id, error: { code: -32603, message: 'Internal error' } });
  }
}

let rest = Buffer.alloc(0);
process.stdin.on('data', (part) => {
  rest = Buffer.concat([rest, part]);
  for (let end = rest.indexOf(10); end >= 0; end = rest.indexOf(10)) {
    const line = rest.slice(0, end).toString('utf8').trim();
    rest = rest.slice(end + 1);
    if (line) take(line);
  }
});
process.stdin.on('end', () => process.exit(0));
