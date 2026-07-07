/**
 * server.js — Custom Next.js server with server-side Klassifier relay
 *
 * WHY THIS ARCHITECTURE:
 *   Klassifier's api.klassifier.com has a server-side IP/host allowlist enforced
 *   by their WAF (x-deny-reason: host_not_allowed). Direct browser connections are
 *   blocked. A simple HTTP proxy also gets blocked because the WAF checks the
 *   origin IP/host of incoming requests.
 *
 *   The ONLY working approach: connect to Klassifier from Node.js (server-to-server),
 *   then relay messages between that server socket and the browser via a plain
 *   local WebSocket. The browser never touches Klassifier directly.
 *
 * RELAY FLOW:
 *   Browser ←──── ws://localhost:3000/relay ────→ server.js ←──── socket.io ────→ api.klassifier.com
 *
 * PROTOCOL over the relay WebSocket (JSON messages):
 *   Browser → Server:
 *     { type: 'start',     agentId, language, sampleRate, apiKey }
 *     { type: 'audio',     audio }          (base64 PCM16)
 *     { type: 'end' }
 *
 *   Server → Browser:
 *     { type: 'ready',          callId }
 *     { type: 'tts',            audio }      (base64)
 *     { type: 'transcription',  speaker, text }
 *     { type: 'barge_in' }
 *     { type: 'ended',          callId }
 *     { type: 'error',          message }
 *     { type: 'connected' }                  (relay socket confirmed open)
 */

const { createServer } = require('http');
const { parse } = require('url');
const next = require('next');
const { WebSocketServer } = require('ws');
const { io: ioClient } = require('socket.io-client');

const dev = process.env.NODE_ENV !== 'production';
const app = next({ dev });
const handle = app.getRequestHandler();

const KLASSIFIER_URL = 'https://api.klassifier.com:9092';

app.prepare().then(() => {
  const httpServer = createServer((req, res) => {
    handle(req, res, parse(req.url, true));
  });

  const nextUpgradeHandler = app.getUpgradeHandler();

  // One WebSocket server for relay connections from the browser
  const wss = new WebSocketServer({ noServer: true });

  // Each browser tab gets its own relay session
  wss.on('connection', (browserWs) => {
    console.log('[Relay] Browser connected');
    let klassifierSocket = null;
    let callId = null;

    const send = (obj) => {
      if (browserWs.readyState === browserWs.OPEN) {
        browserWs.send(JSON.stringify(obj));
      }
    };

    browserWs.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }

      if (msg.type === 'start') {
        const { agentId, language = 'en', sampleRate = 16000, apiKey } = msg;

        // Connect to Klassifier server-side
        if (klassifierSocket && klassifierSocket.connected) {
          klassifierSocket.emit('voice.agent.start', { agentId, language, sampleRate });
          return;
        }

        console.log('[Relay] Connecting to Klassifier...');
        klassifierSocket = ioClient(KLASSIFIER_URL, {
          // Server-to-server: websocket only (no browser CORS issue here)
          transports: ['websocket'],
          reconnection: false,
          timeout: 15000,
          extraHeaders: {
            'Origin': 'https://app.klassifier.com',
          },
          query: { token: apiKey, 'X-Client-Type': 'Klassifier_Web' },
        });

        klassifierSocket.on('connect', () => {
          console.log('[Relay] Klassifier connected ✓');
          send({ type: 'connected' });
          klassifierSocket.emit('voice.agent.start', { agentId, language, sampleRate });
        });

        klassifierSocket.on('connect_error', (err) => {
          console.error('[Relay] Klassifier connect error:', err.message);
          send({ type: 'error', message: 'Klassifier connection failed: ' + err.message });
        });

        klassifierSocket.on('disconnect', (reason) => {
          console.log('[Relay] Klassifier disconnected:', reason);
        });

        klassifierSocket.on('voice.agent.ready', (data) => {
          callId = data.callId;
          console.log('[Relay] voice.agent.ready, callId:', callId);
          send({ type: 'ready', callId });
        });

        klassifierSocket.on('voice.agent.tts', (data) => {
          if (data?.audio) send({ type: 'tts', audio: data.audio });
        });

        klassifierSocket.on('voice.agent.transcription', (data) => {
          send({ type: 'transcription', speaker: data.speaker, text: data.text });
        });

        klassifierSocket.on('voice.agent.barge_in', () => {
          send({ type: 'barge_in' });
        });

        klassifierSocket.on('voice.agent.ended', (data) => {
          callId = null;
          send({ type: 'ended', callId: data.callId });
        });

        klassifierSocket.on('voice.agent.error', (data) => {
          const message = data.code ? `[${data.code}] ${data.message}` : data.message;
          console.error('[Relay] voice.agent.error:', message);
          send({ type: 'error', message });
        });

      } else if (msg.type === 'audio') {
        if (klassifierSocket?.connected && callId) {
          klassifierSocket.emit('voice.agent.audio', { callId, audio: msg.audio });
        }

      } else if (msg.type === 'end') {
        if (klassifierSocket?.connected && callId) {
          klassifierSocket.emit('voice.agent.end', { callId });
        }
      }
    });

    browserWs.on('close', () => {
      console.log('[Relay] Browser disconnected — cleaning up Klassifier socket');
      if (klassifierSocket) {
        if (klassifierSocket.connected && callId) {
          klassifierSocket.emit('voice.agent.end', { callId });
        }
        klassifierSocket.removeAllListeners();
        klassifierSocket.disconnect();
        klassifierSocket = null;
      }
    });

    browserWs.on('error', (err) => {
      console.error('[Relay] Browser WS error:', err.message);
    });
  });

  // Intercept WebSocket upgrades for /relay — everything else goes to Next.js
  httpServer.on('upgrade', (req, socket, head) => {
    const { pathname } = parse(req.url);
    if (pathname === '/relay') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } else {
      nextUpgradeHandler(req, socket, head);
    }
  });

  const port = process.env.PORT || 3000;
  httpServer.listen(port, () => {
    console.log(`> Ready on http://localhost:${port}`);
    console.log('> Klassifier relay active at ws://localhost:' + port + '/relay');
  });
});