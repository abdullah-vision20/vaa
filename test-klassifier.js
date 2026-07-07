const { io } = require('socket.io-client');
const https = require('https');

const API_KEY  = 'edd321a9-234e-4bdb-a101-79877db4b51a';
const AGENT_ID = 176;
const URL      = 'https://api.klassifier.com';

function tryConnect(label, opts) {
  return new Promise((resolve) => {
    console.log(`\n[${label}] Trying...`);
    const socket = io(URL, { reconnection: false, timeout: 8000, ...opts });

    socket.on('connect', () => {
      console.log(`[${label}] ✓ CONNECTED! Socket ID: ${socket.id}`);
      socket.emit('voice.agent.start', { agentId: AGENT_ID, language: 'en', sampleRate: 16000 });
    });

    socket.on('connect_error', (err) => {
      console.log(`[${label}] ✗ Failed: ${err.message} — ${err.description?.message || ''}`);
      socket.disconnect();
      resolve(false);
    });

    socket.on('voice.agent.ready', (data) => {
      console.log(`[${label}] ✓ Agent ready! callId: ${data.callId}`);
      socket.disconnect();
      resolve(true);
    });

    socket.onAny((event, ...args) => {
      if (!['connect','connect_error','disconnect'].includes(event)) {
        console.log(`[${label}] Event: ${event}`, JSON.stringify(args).slice(0, 120));
      }
    });

    setTimeout(() => {
      console.log(`[${label}] ✗ Timeout`);
      socket.disconnect();
      resolve(false);
    }, 9000);
  });
}

async function main() {
  console.log('=== Klassifier Connection Test ===');
  console.log('Node.js:', process.version);
  console.log('URL:', URL);
  console.log('API Key:', API_KEY);

  // 1. Websocket only with Origin header (current setup)
  await tryConnect('ws + Origin', {
    transports: ['websocket'],
    extraHeaders: { 'Origin': 'https://app.klassifier.com' },
    query: { apiKey: API_KEY },
  });

  // 2. Polling first, then websocket
  await tryConnect('polling→ws + Origin', {
    transports: ['polling', 'websocket'],
    extraHeaders: { 'Origin': 'https://app.klassifier.com' },
    query: { apiKey: API_KEY },
  });

  // 3. Websocket only, no Origin header
  await tryConnect('ws no Origin', {
    transports: ['websocket'],
    query: { apiKey: API_KEY },
  });

  // 4. Websocket only, apiKey in auth instead of query
  await tryConnect('ws + auth object', {
    transports: ['websocket'],
    extraHeaders: { 'Origin': 'https://app.klassifier.com' },
    auth: { apiKey: API_KEY },
  });

  // 5. Websocket only, Authorization header
  await tryConnect('ws + Authorization header', {
    transports: ['websocket'],
    extraHeaders: {
      'Origin': 'https://app.klassifier.com',
      'Authorization': `Bearer ${API_KEY}`,
    },
  });

  // 6. Check raw HTTP response from socket.io path
  console.log('\n[raw HTTP] Checking /socket.io/ HTTP response...');
  await new Promise((resolve) => {
    https.get(`${URL}/socket.io/?EIO=4&transport=polling`, {
      headers: { 'Origin': 'https://app.klassifier.com' }
    }, (res) => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => {
        console.log(`[raw HTTP] Status: ${res.statusCode}`);
        console.log(`[raw HTTP] Body: ${body.slice(0, 200)}`);
        resolve();
      });
    }).on('error', e => { console.log('[raw HTTP] Error:', e.message); resolve(); });
  });

  console.log('\n=== Done ===');
  process.exit(0);
}

main();
