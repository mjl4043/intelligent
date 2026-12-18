// Free voice chat with WebRTC. Voice goes phone to phone; the game server only passes
// short setup messages ('rtc') and who is on voice ('voice'). Mesh: each player links to
// every other player on voice. Audio only, so 8 players (7 links each) is fine on a phone.
const ICE = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  // Free public relay for networks that block direct links (Metered Open Relay project).
  { urls: ['turn:openrelay.metered.ca:80', 'turn:openrelay.metered.ca:443', 'turns:openrelay.metered.ca:443?transport=tcp'], username: 'openrelayproject', credential: 'openrelayproject' },
];

window.createVoice = function createVoice({ send, onChange }) {
  let me = -1;
  let local = null; // MediaStream from the mic
  let muted = false;
  let roster = {}; // seat -> { muted }
  const peers = new Map(); // seat -> { pc, audio, polite, making }
  const talking = new Set();
  let ctx = null;
  const meters = new Map(); // seat -> { an, buf }
  let meterTimer = null;

  const on = () => !!local;
  const emit = () => onChange && onChange({ on: on(), muted, roster: { ...roster }, talking: new Set(talking) });

  function meter(seat, stream) {
    try {
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === 'suspended') ctx.resume();
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser(); an.fftSize = 512;
      src.connect(an);
      meters.set(seat, { an, buf: new Uint8Array(an.fftSize) });
    } catch { /* no meter, voice still works */ }
    if (!meterTimer) meterTimer = setInterval(tick, 150);
  }
  function tick() {
    let changed = false;
    meters.forEach((m, seat) => {
      m.an.getByteTimeDomainData(m.buf);
      let sum = 0; for (let i = 0; i < m.buf.length; i++) { const v = (m.buf[i] - 128) / 128; sum += v * v; }
      const loud = Math.sqrt(sum / m.buf.length) > 0.04 && !(seat === me && muted) && !(roster[seat] && roster[seat].muted);
      if (loud !== talking.has(seat)) { if (loud) talking.add(seat); else talking.delete(seat); changed = true; }
    });
    if (changed) emit();
  }

  function peer(seat) {
    if (peers.has(seat)) return peers.get(seat);
    const pc = new RTCPeerConnection({ iceServers: ICE });
    (window.__pcs = window.__pcs || []).push(pc); // read by test/voice.js
    const audio = new Audio(); audio.autoplay = true; audio.playsInline = true;
    const p = { pc, audio, polite: me > seat, making: false };
    peers.set(seat, p);
    local.getTracks().forEach((t) => pc.addTrack(t, local));
    pc.ontrack = (e) => { audio.srcObject = e.streams[0]; audio.play().catch(() => {}); meter(seat, e.streams[0]); };
    pc.onicecandidate = (e) => { if (e.candidate) send({ type: 'rtc', to: seat, data: { ice: e.candidate.toJSON() } }); };
    pc.onnegotiationneeded = async () => {
      try { p.making = true; await pc.setLocalDescription(); send({ type: 'rtc', to: seat, data: { sdp: pc.localDescription.toJSON() } }); } catch { /* retry on next change */ } finally { p.making = false; }
    };
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') pc.restartIce(); };
    return p;
  }
  function drop(seat) {
    const p = peers.get(seat);
    if (p) { p.pc.close(); p.audio.srcObject = null; peers.delete(seat); }
    meters.delete(seat); talking.delete(seat);
  }

  // "Perfect negotiation": the polite side gives way when both offer at once.
  async function onRtc(from, data) {
    if (!on() || !roster[from]) return;
    const p = peer(from), pc = p.pc;
    try {
      if (data.sdp) {
        const clash = data.sdp.type === 'offer' && (p.making || pc.signalingState !== 'stable');
        if (clash && !p.polite) return;
        await pc.setRemoteDescription(data.sdp);
        if (data.sdp.type === 'offer') { await pc.setLocalDescription(); send({ type: 'rtc', to: from, data: { sdp: pc.localDescription.toJSON() } }); }
      } else if (data.ice) {
        await pc.addIceCandidate(data.ice).catch(() => {});
      }
    } catch { /* bad message: ignore */ }
  }

  function onRoster(v) {
    roster = v || {};
    if (on() && !roster[me]) send({ type: 'voice', on: true, muted }); // server lost us (seat moved): say hello again
    [...peers.keys()].forEach((s) => { if (!roster[s]) drop(s); });
    // The newer seat number reaches out, so each pair makes exactly one call.
    if (on()) Object.keys(roster).map(Number).forEach((s) => { if (s !== me && !peers.has(s) && me > s) peer(s); });
    emit();
  }

  async function join() {
    if (on()) return;
    local = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    muted = false;
    meter(me, local);
    send({ type: 'voice', on: true, muted });
    emit();
  }
  function leave() {
    [...peers.keys()].forEach(drop);
    if (local) local.getTracks().forEach((t) => t.stop());
    local = null; meters.clear(); talking.clear();
    send({ type: 'voice', on: false });
    emit();
  }
  function setMuted(v) {
    muted = !!v;
    if (local) local.getAudioTracks().forEach((t) => { t.enabled = !muted; });
    send({ type: 'voice', on: on(), muted });
    emit();
  }
  function setSeat(seat) {
    if (seat === me) return;
    const was = on();
    if (was) { [...peers.keys()].forEach(drop); }
    me = seat;
    if (was) send({ type: 'voice', on: true, muted });
  }
  // After a reconnect the server forgot us: start the calls fresh.
  function rejoin() {
    if (!on()) return;
    [...peers.keys()].forEach(drop);
    send({ type: 'voice', on: true, muted });
  }
  return { join, leave, setMuted, setSeat, rejoin, onRtc, onRoster, isOn: on, isMuted: () => muted, peers };
};
