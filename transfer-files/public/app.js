const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
const ws = new WebSocket(`${proto}//${location.host}`);
ws.binaryType = 'arraybuffer';

let pc = null;
let dc = null;
let isInitiator = false;
let wakeLock = null;
let pendingCandidates = [];
let currentRoom = '';
let transportMode = null; // 'p2p' or 'relay'
let fallbackTimer = null;
const CHUNK_SIZE = 65536;

const rtcConfig = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    {
      urls: 'turn:openrelay.metered.ca:80',
      username: 'openrelayproject',
      credential: 'openrelayproject'
    },
    {
      urls: 'turn:openrelay.metered.ca:443?transport=tcp',
      username: 'openrelayproject',
      credential: 'openrelayproject'
    }
  ]
};

const lobbyView = document.getElementById('lobbyView');
const connectingView = document.getElementById('connectingView');
const transferView = document.getElementById('transferView');
const connectingTitle = document.getElementById('connectingTitle');
const connectingSub = document.getElementById('connectingSub');
const fileList = document.getElementById('fileList');

function showView(view) {
  lobbyView.classList.add('hidden');
  connectingView.classList.add('hidden');
  transferView.classList.add('hidden');
  view.classList.remove('hidden');
}

function showConnecting(title, sub) {
  connectingTitle.textContent = title;
  connectingSub.textContent = sub;
  showView(connectingView);
}

function activateTransferUI(mode) {
  if (transportMode === 'p2p') return; // Never downgrade active P2P
  transportMode = mode;
  clearTimeout(fallbackTimer);
  document.getElementById('connModeLabel').textContent = mode === 'p2p' ? 'P2P Direct' : 'Encrypted Relay';
  document.getElementById('activeRoomLabel').textContent = `Room ${currentRoom}`;
  showView(transferView);
  requestWakeLock();
}

async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
  } catch {}
}

document.getElementById('cancelBtn').onclick = () => {
  location.href = '/';
};

ws.onopen = () => {
  const urlCode = new URLSearchParams(location.search).get('code');
  if (urlCode) {
    currentRoom = urlCode.toUpperCase().trim();
    showConnecting(`Joining room ${currentRoom}...`, 'Looking for host device');
    ws.send(JSON.stringify({ type: 'join', code: currentRoom }));
  } else {
    ws.send(JSON.stringify({ type: 'create' }));
  }
};

ws.onmessage = async (event) => {
  // Incoming binary chunk over WebSocket relay fallback
  if (event.data instanceof ArrayBuffer) {
    handleIncomingChunk(event.data);
    return;
  }

  const msg = JSON.parse(event.data);

  if (msg.type === 'created') {
    currentRoom = msg.code;
    document.getElementById('myCode').textContent = msg.code;
    const joinUrl = `${location.origin}/?code=${msg.code}`;
    new QRCode(document.getElementById('qrcode'), { text: joinUrl, width: 132, height: 132 });
  }

  if (msg.type === 'peer-joined') {
    isInitiator = false;
    showConnecting('Device found', 'Negotiating direct connection...');
    startWebRTC();
  }

  if (msg.type === 'joined') {
    isInitiator = true;
    currentRoom = msg.code;
    showConnecting(`Joined ${msg.code}`, 'Negotiating direct connection...');
    startWebRTC();
  }

  if (msg.type === 'signal') {
    if (msg.data.useRelay) {
      activateTransferUI('relay');
      return;
    }

    if (!pc) startWebRTC();

    if (msg.data.sdp) {
      await pc.setRemoteDescription(new RTCSessionDescription(msg.data.sdp));
      for (const candidate of pendingCandidates) {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      }
      pendingCandidates = [];

      if (msg.data.sdp.type === 'offer') {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        ws.send(JSON.stringify({ type: 'signal', data: { sdp: pc.localDescription } }));
      }
    } else if (msg.data.candidate) {
      if (pc.remoteDescription && pc.remoteDescription.type) {
        await pc.addIceCandidate(new RTCIceCandidate(msg.data.candidate));
      } else {
        pendingCandidates.push(msg.data.candidate);
      }
    }
  }

  if (msg.type === 'relay-meta') {
    handleIncomingMeta(msg.data);
  }

  if (msg.type === 'peer-left') {
    alert('The other device disconnected.');
    location.href = '/';
  }

  if (msg.type === 'error') {
    alert(msg.message);
    location.href = '/';
  }
};

document.getElementById('joinBtn').onclick = () => {
  const code = document.getElementById('joinInput').value.trim().toUpperCase();
  if (code.length !== 6) return;
  currentRoom = code;
  showConnecting(`Joining room ${code}...`, 'Looking for host device');
  ws.send(JSON.stringify({ type: 'join', code }));
};

document.getElementById('joinInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('joinBtn').click();
});

function switchToRelayFallback() {
  if (transportMode === 'p2p') return;
  ws.send(JSON.stringify({ type: 'signal', data: { useRelay: true } }));
  activateTransferUI('relay');
}

function startWebRTC() {
  if (pc) return;
  pc = new RTCPeerConnection(rtcConfig);

  // If CGNAT or Brave blocks direct P2P within 4 seconds, seamlessly use encrypted WSS relay
  fallbackTimer = setTimeout(() => {
    if (!dc || dc.readyState !== 'open') {
      switchToRelayFallback();
    }
  }, 4000);

  pc.onicecandidate = (e) => {
    if (e.candidate) {
      ws.send(JSON.stringify({ type: 'signal', data: { candidate: e.candidate } }));
    }
  };

  pc.oniceconnectionstatechange = () => {
    if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'disconnected') {
      switchToRelayFallback();
    }
  };

  if (isInitiator) {
    dc = pc.createDataChannel('files', { ordered: true });
    setupDataChannel();
    pc.createOffer()
      .then(offer => pc.setLocalDescription(offer))
      .then(() => ws.send(JSON.stringify({ type: 'signal', data: { sdp: pc.localDescription } })));
  } else {
    pc.ondatachannel = (e) => {
      dc = e.channel;
      setupDataChannel();
    };
  }
}

let incomingMeta = null;
let incomingChunks = [];
let receivedBytes = 0;
let currentBar = null;

function setupDataChannel() {
  dc.binaryType = 'arraybuffer';
  dc.onopen = () => {
    activateTransferUI('p2p');
  };

  dc.onmessage = (e) => {
    if (typeof e.data === 'string') {
      handleIncomingMeta(JSON.parse(e.data));
    } else {
      handleIncomingChunk(e.data);
    }
  };
}

function handleIncomingMeta(meta) {
  if (meta.type === 'file-start') {
    incomingMeta = meta;
    incomingChunks = [];
    receivedBytes = 0;
    currentBar = addFileRow(`Receiving: ${meta.name} (${formatBytes(meta.size)})`);
  } else if (meta.type === 'file-end') {
    const blob = new Blob(incomingChunks, { type: incomingMeta.mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = incomingMeta.name;
    link.className = 'dl';
    link.textContent = `Download ${incomingMeta.name}`;
    currentBar.parentElement.parentElement.appendChild(link);
    link.click();
    incomingChunks = [];
  }
}

function handleIncomingChunk(buffer) {
  incomingChunks.push(buffer);
  receivedBytes += buffer.byteLength;
  if (currentBar && incomingMeta) {
    currentBar.style.width = `${Math.min(100, (receivedBytes / incomingMeta.size) * 100)}%`;
  }
}

function addFileRow(label) {
  const div = document.createElement('div');
  div.className = 'file-item';
  div.innerHTML = `<div>${label}</div><div class="progress"><div class="bar"></div></div>`;
  fileList.prepend(div);
  return div.querySelector('.bar');
}

function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024, sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

async function sendFile(file) {
  const useP2P = dc && dc.readyState === 'open';
  if (!useP2P && ws.readyState !== 1) return;

  const bar = addFileRow(`Sending: ${file.name} (${formatBytes(file.size)})`);
  const startMeta = { type: 'file-start', name: file.name, size: file.size, mime: file.type };

  if (useP2P) {
    dc.send(JSON.stringify(startMeta));
  } else {
    ws.send(JSON.stringify({ type: 'relay-meta', data: startMeta }));
  }

  let offset = 0;
  while (offset < file.size) {
    const buffered = useP2P ? dc.bufferedAmount : ws.bufferedAmount;
    if (buffered > 1024 * 1024 * 4) {
      await new Promise(r => setTimeout(r, 20));
      continue;
    }
    const slice = file.slice(offset, offset + CHUNK_SIZE);
    const buf = await slice.arrayBuffer();

    if (useP2P) {
      dc.send(buf);
    } else {
      ws.send(buf);
    }

    offset += buf.byteLength;
    bar.style.width = `${Math.min(100, (offset / file.size) * 100)}%`;
  }

  const endMeta = { type: 'file-end' };
  if (useP2P) {
    dc.send(JSON.stringify(endMeta));
  } else {
    ws.send(JSON.stringify({ type: 'relay-meta', data: endMeta }));
  }
}

const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('fileInput');
dropzone.onclick = () => fileInput.click();
fileInput.onchange = (e) => [...e.target.files].forEach(sendFile);
dropzone.ondragover = (e) => { e.preventDefault(); dropzone.classList.add('drag'); };
dropzone.ondragleave = () => dropzone.classList.remove('drag');
dropzone.ondrop = (e) => {
  e.preventDefault();
  dropzone.classList.remove('drag');
  [...e.dataTransfer.files].forEach(sendFile);
};
