const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const rooms = new Map();
const rateLimits = new Map();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, `http://${req.headers.host}`).pathname;
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.join(__dirname, 'public', path.normalize(safePath).replace(/^(\.\.[\/\\])+/, ''));

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, maxPayload: 1024 * 1024 * 16 });

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return rooms.has(code) ? generateCode() : code;
}

function isRateLimited(ip) {
  const now = Date.now();
  const timestamps = (rateLimits.get(ip) || []).filter(t => now - t < 60000);
  if (timestamps.length >= 60) return true;
  timestamps.push(now);
  rateLimits.set(ip, timestamps);
  return false;
}

wss.on('connection', (ws, req) => {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  ws.roomCode = null;

  ws.on('message', (raw, isBinary) => {
    // Relay binary file chunks if WebRTC falls back to WebSocket relay
    if (isBinary) {
      if (!ws.roomCode) return;
      const peers = rooms.get(ws.roomCode) || [];
      peers.forEach(peer => {
        if (peer !== ws && peer.readyState === 1) {
          peer.send(raw, { binary: true });
        }
      });
      return;
    }

    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === 'create') {
      if (isRateLimited(ip)) {
        return ws.send(JSON.stringify({ type: 'error', message: 'Rate limit reached. Wait a moment.' }));
      }
      const code = generateCode();
      rooms.set(code, [ws]);
      ws.roomCode = code;
      ws.send(JSON.stringify({ type: 'created', code }));
    }

    if (msg.type === 'join') {
      const code = String(msg.code || '').toUpperCase().trim();
      const peers = rooms.get(code);
      if (!peers) {
        return ws.send(JSON.stringify({ type: 'error', message: 'Room not found.' }));
      }
      if (peers.length >= 2) {
        return ws.send(JSON.stringify({ type: 'error', message: 'Room is full.' }));
      }
      peers.push(ws);
      ws.roomCode = code;
      peers[0].send(JSON.stringify({ type: 'peer-joined' }));
      ws.send(JSON.stringify({ type: 'joined', code }));
    }

    if (msg.type === 'signal' && ws.roomCode) {
      const peers = rooms.get(ws.roomCode) || [];
      peers.forEach(peer => {
        if (peer !== ws && peer.readyState === 1) {
          peer.send(JSON.stringify({ type: 'signal', data: msg.data }));
        }
      });
    }

    if (msg.type === 'relay-meta' && ws.roomCode) {
      const peers = rooms.get(ws.roomCode) || [];
      peers.forEach(peer => {
        if (peer !== ws && peer.readyState === 1) {
          peer.send(JSON.stringify({ type: 'relay-meta', data: msg.data }));
        }
      });
    }
  });

  ws.on('close', () => {
    if (!ws.roomCode) return;
    const peers = rooms.get(ws.roomCode);
    if (!peers) return;
    const remaining = peers.filter(p => p !== ws);
    if (remaining.length === 0) {
      rooms.delete(ws.roomCode);
    } else {
      rooms.set(ws.roomCode, remaining);
      remaining[0].send(JSON.stringify({ type: 'peer-left' }));
    }
  });
});

server.listen(80, () => console.log('Transfer server running on port 80'));
