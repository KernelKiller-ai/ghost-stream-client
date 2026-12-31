// Node-run smoke test for the core signaling + media modules.
// (No real socket/camera is used — APIs are faked.)
// Run: node client-web/tests/core.test.js

const { SignalingClient, SIGNALING_URL, DEFAULT_URL } = await import("../src/core/signalingClient.js");
const { MediaStreamController } = await import("../src/core/mediaStream.js");

let failures = 0;
const check = (name, cond) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}`);
  if (!cond) failures++;
};

// ---- Fake WebSocket ----
const sockets = [];
globalThis.WebSocket = class FakeWebSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sentMessages = [];
    this.onopen = this.onmessage = this.onclose = this.onerror = null;
    sockets.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }
  send(data) {
    this.lastSent = JSON.parse(data);
    this.sentMessages.push(this.lastSent);
  }
  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1000 });
  }
};

// ---- Signaling client ----
const defaultSig = new SignalingClient();
check("default url uses SIGNALING_URL", defaultSig.url === SIGNALING_URL && defaultSig.url === DEFAULT_URL);
check("signaling url does not have trailing /ws", !defaultSig.url.endsWith("/ws"));
check(
  "signaling url resolves to localhost or render backend",
  defaultSig.url === "ws://localhost:8787" || defaultSig.url === "wss://ghost-stream-backend.onrender.com",
);

const inviteToken = "A".repeat(43);
const sig = new SignalingClient({
  url: "ws://fake",
  room: "XYZ123",
  token: inviteToken,
  isHost: true,
});
let joined = null,
  offer = null,
  ice = null,
  knock = null,
  approval = null,
  reconnects = 0;
sig.onJoined = (_room, _peer, peers, isHost) => {
  joined = peers;
  check("host role returned by signaling", isHost === true);
};
sig.onKnockRequest = (request) => { knock = request; };
sig.onKnockApproved = (result) => { approval = result; };
sig.onOffer = (_from, sdp) => {
  offer = sdp;
};
sig.onIceCandidate = (_from, c) => {
  ice = c;
};
sig.onReconnecting = () => {
  reconnects++;
};

await sig.connect();
check("socket opened", sig.isConnected);
check(
  "join-room sent on connect",
  sig._ws.lastSent?.type === "join-room" &&
    sig._ws.lastSent.roomId === "XYZ123" &&
    sig._ws.lastSent.token === inviteToken &&
    sig._ws.lastSent.isHost === true,
);
check("peerId generated (16 hex chars)", /^[0-9a-f]{16}$/.test(sig.peerId));

sig._handleMessage(
  JSON.stringify({ type: "joined", room: "XYZ123", peers: ["p2"], isHost: true }),
);
check("joined callback emitted", joined?.[0] === "p2");
sig._handleMessage(
  JSON.stringify({ type: "knock-request", peerId: "p3", timestamp: 123 }),
);
check(
  "host knock request routed",
  knock?.peerId === "p3" && knock.timestamp === 123,
);
sig._handleMessage(
  JSON.stringify({ type: "knock-approved", peerId: "p3", room: "XYZ123" }),
);
check("knock approval routed", approval?.peerId === "p3");
sig._handleMessage(
  JSON.stringify({ type: "sdp-offer", from: "p2", sdp: { type: "offer" } }),
);
check("offer routed to manager", offer?.type === "offer");
sig._handleMessage(
  JSON.stringify({
    type: "ice-candidate",
    from: "p2",
    candidate: { candidate: "cand" },
  }),
);
check("ice candidate routed", ice?.candidate === "cand");

sig.sendOffer("p2", { type: "offer", sdp: "v=0" });
check(
  "sendOffer serialises to peer",
  sig._ws.lastSent.type === "sdp-offer" && sig._ws.lastSent.to === "p2",
);
sig.sendIceCandidate("p2", { candidate: "c", sdpMid: "0", sdpMLineIndex: 0 });
check(
  "sendIceCandidate trims to wire fields",
  sig._ws.lastSent.candidate.sdpMid === "0" &&
    !("toJSON" in sig._ws.lastSent.candidate),
);
sig.approveKnock("p3");
check(
  "host approval packet sent",
  sig._ws.lastSent.type === "knock-approved" && sig._ws.lastSent.to === "p3",
);
const rotatedToken = "B".repeat(43);
sig.rotateRoomToken(rotatedToken);
check(
  "invite rotation packet sent and retained",
  sig._ws.lastSent.type === "rotate-room-token" &&
    sig._ws.lastSent.token === rotatedToken &&
    sig.roomToken === rotatedToken,
);

let lobbyPeers = null;
let lobbyIncoming = null;
let lobbyMatch = null;
let lobbyDeclined = null;
sig.onLobbyList = (peers) => { lobbyPeers = peers; };
sig.onLobbyInviteIncoming = (inv) => { lobbyIncoming = inv; };
sig.onLobbyMatch = (match) => { lobbyMatch = match; };
sig.onLobbyInviteDeclined = (dec) => { lobbyDeclined = dec; };

sig.joinLobby("  Anurag  ");
check(
  "joinLobby sends trimmed displayName and peerId",
  sig._ws.lastSent?.type === "lobby-join" &&
    sig._ws.lastSent.displayName === "Anurag" &&
    sig._ws.lastSent.peerId === sig.peerId,
);
sig.sendLobbyInvite("peer-2");
check(
  "sendLobbyInvite serialises targetPeerId",
  sig._ws.lastSent?.type === "lobby-invite" && sig._ws.lastSent.targetPeerId === "peer-2",
);
sig.sendLobbyInviteResponse({ fromPeerId: "peer-2", roomId: "ROOM1", token: "tok", accepted: true });
check(
  "sendLobbyInviteResponse serialises acceptance",
  sig._ws.lastSent?.type === "lobby-invite-response" &&
    sig._ws.lastSent.accepted === true &&
    sig._ws.lastSent.roomId === "ROOM1",
);
sig.leaveLobby();
check("leaveLobby sends lobby-leave", sig._ws.lastSent?.type === "lobby-leave");

sig._handleMessage(JSON.stringify({ type: "lobby-list", peers: [{ peerId: "p2", displayName: "Sam" }] }));
sig._handleMessage(JSON.stringify({ type: "lobby-invite-incoming", fromPeerId: "p2", fromName: "Sam", roomId: "R1", token: "T1" }));
sig._handleMessage(JSON.stringify({ type: "lobby-match", roomId: "R1", token: "T1", role: "host" }));
sig._handleMessage(JSON.stringify({ type: "lobby-invite-declined", targetPeerId: "p2", targetName: "Sam", roomId: "R1" }));
check(
  "lobby events routed to callbacks",
  lobbyPeers?.length === 1 &&
    lobbyIncoming?.fromName === "Sam" &&
    lobbyMatch?.role === "host" &&
    lobbyDeclined?.targetName === "Sam",
);

// queueing while down
sig.disconnect();
check("intentional close -> no reconnect", reconnects === 0);
const queuedOk = sig.sendAnswer("p2", { type: "answer" }) === false;
check(
  "send queues while socket down",
  queuedOk && sig._pendingQueue.length === 1,
);

await sig.connect();
check(
  "join-room re-sent on reconnect",
  sig._ws.sentMessages.some(
    (message) => message.type === "join-room" && message.roomId === "XYZ123",
  ),
);
check(
  "queue flushed on reconnect",
  sig._pendingQueue.length === 0 &&
    sig._ws.lastSent?.type === "sdp-answer",
);

// reconnect after unexpected drop
sig._ws.close(); // simulated server drop
await new Promise((r) => setTimeout(r, 900));
check(
  "auto-reconnect after unexpected drop",
  reconnects >= 1 && sig.isConnected,
);

// ---- Media controller (fake getUserMedia) ----
const tracks = {
  audio: () => ({
    kind: "audio",
    enabled: true,
    readyState: "live",
    stop() {
      this.readyState = "ended";
    },
  }),
  video: () => ({
    kind: "video",
    enabled: true,
    readyState: "live",
    stop() {
      this.readyState = "ended";
    },
  }),
};
let sentConstraints = null;
let failCount = 0;
const makeTrack = (kind) => ({ kind, enabled: true, readyState: "live", stop() { this.readyState = "ended"; } });
let audioTrack = makeTrack("audio");
let videoTrack = makeTrack("video");
const nav = {
  mediaDevices: {
    getUserMedia: async (c) => {
      sentConstraints = c;
      if (failCount > 0) {
        failCount--;
        throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
      }
      if (c.video && c.audio) {
        audioTrack = makeTrack("audio");
        videoTrack = makeTrack("video");
      } else if (c.audio) {
        audioTrack = makeTrack("audio");
        videoTrack = [];
      } else {
        audioTrack = [];
        videoTrack = makeTrack("video");
      }
      const s = {
        _audio: Array.isArray(audioTrack) ? [] : [audioTrack],
        _video: Array.isArray(videoTrack) ? [] : [videoTrack],
        getAudioTracks() { return this._audio; },
        getVideoTracks() { return this._video; },
        getTracks() { return [...this._audio, ...this._video]; },
        addTrack(t) { (t.kind === "audio" ? this._audio : this._video).push(t); },
        removeTrack(t) {
          const list = t.kind === "audio" ? this._audio : this._video;
          const idx = list.indexOf(t);
          if (idx >= 0) list.splice(idx, 1);
        },
      };
      return s;
    },
  },
};
function this_s_tracks(s) {
  return [...s.getAudioTracks(), ...s.getVideoTracks()];
}
Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });
globalThis.location = { protocol: "https:", hostname: "example.com" };

const media = new MediaStreamController();
const res = await media.acquire();
check("full video+audio acquired", res.mode === "full" && media.videoEnabled && media.audioEnabled);

media.toggleMute(false);
check(
  "mute flips audio track enabled",
  !media.audioEnabled && media.stream.getAudioTracks()[0].enabled === false,
);
media.toggleMute(); // toggle back
check("unmute toggles back on", media.audioEnabled);

media.toggleCamera(false);
check("camera disable flips video track enabled", !media.videoEnabled);
media.toggleVideo(true);
check("camera re-enable via toggleVideo works", media.videoEnabled);

const oldVideoTrack = media.stream.getVideoTracks()[0];
const flipped = await media.flipCamera();
check(
  "flipCamera switches facingMode, stops old track, and updates stream",
  flipped.switched === true &&
    flipped.facingMode === "environment" &&
    oldVideoTrack.readyState === "ended" &&
    media.stream.getVideoTracks()[0] === flipped.track,
);

// fallback: NotAllowedError on full rung skips redundant full rung and falls back to audio-only
failCount = 1;
const media2 = new MediaStreamController();
const res2 = await media2.acquire();
check(
  "permission denial falls back to audio-only without retrying full",
  res2.mode === "audio-only" && !res2.error,
);
check(
  "failure described for UI",
  /denied|unavailable/.test(media2.describeFailure()) ||
    media2.lastError === null,
);

// teardown
const media3 = new MediaStreamController();
await media3.acquire();
const torn = media3.teardown();
check(
  "teardown stops all tracks",
  torn.stopped >= 2 && media3.stream === null && media3.mode === "none",
);

console.log(
  failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`,
);
process.exit(failures === 0 ? 0 : 1);
