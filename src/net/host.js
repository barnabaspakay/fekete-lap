// The TV is the game server: it holds the game, accepts the phones' connections and sends everyone
// their view after every change. It saves the game in localStorage, so reloading the TV page
// (or restarting its browser) picks the game up again with the same room code.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Game, GameError } from '../game/game.js';
import { decks } from '../game/decks.js';
import { DEAD_AFTER, Peer, PEER_OPTIONS, PING_EVERY, hostPeerId, randomId } from './peer.js';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O: easy to mix up with 1 and 0
const SAVE_KEY = 'fl.host';
const KEEP_FOR = 3 * 60 * 60 * 1000; // a saved game left alone for 3 hours is dropped
const REJOIN_GRACE = 20000; // after a reload, how long phones get to reconnect before they count as gone
const newCode = () => Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');

function loadSaved() {
  try {
    const s = JSON.parse(localStorage.getItem(SAVE_KEY));
    if (s && Date.now() - s.savedAt < KEEP_FOR) return { ...s, game: Game.restore(decks, s.game) };
  } catch (err) {
    console.warn('Saved game could not be restored', err);
  }
  return null;
}

// Only one TV tab per browser may own the saved game; a second tab opens a room of its own.
// Resolves to a release function, or null if another tab holds the lock.
function claimTab() {
  if (!navigator.locks) return Promise.resolve(() => {}); // not available over plain http (local testing)
  return new Promise((resolve) => {
    navigator.locks.request('fl.host', { ifAvailable: true }, (lock) => {
      if (!lock) return resolve(null);
      return new Promise((release) => resolve(release));
    });
  });
}

class Host {
  constructor(onChange) {
    this.onChange = onChange;
    this.game = null;
    this.code = null;
    this.online = false; // registered on the PeerJS server, so phones can find this room
    this.fatal = null;
    this.links = new Set(); // phone connections: { conn, playerId, lastSeen, closed }
    this.byPlayer = new Map(); // playerId -> link
    this.tv = { conn: null, playerId: null }; // the TV's own buttons act through this link
    this.init();
  }

  async init() {
    const release = await claimTab();
    if (this.stopped) return release?.();
    this.release = release;
    this.persist = !!release;
    const saved = this.persist ? loadSaved() : null;
    this.code = saved?.code ?? newCode();
    // PeerJS lets a peer that shows the same token take its ID straight back, even before
    // the server notices the old page is gone.
    this.token = saved?.token ?? randomId();
    this.game = saved?.game ?? new Game(decks);
    this.restored = !!saved;
    this.savedAt = 0;
    this.pinger = setInterval(() => this.heartbeat(), PING_EVERY);
    this.openPeer();
    this.changed();
  }

  stop() {
    this.stopped = true;
    clearInterval(this.pinger);
    clearTimeout(this.retryTimer);
    clearTimeout(this.graceTimer);
    this.peer?.destroy();
    this.release?.();
  }

  // ---- PeerJS server ----

  openPeer() {
    const peer = (this.peer = new Peer(hostPeerId(this.code), { ...PEER_OPTIONS, token: this.token }));
    peer.on('open', () => {
      if (peer !== this.peer) return;
      this.setOnline(true);
      if (this.restored) {
        this.restored = false;
        this.graceTimer = setTimeout(() => this.dropAbsent(), REJOIN_GRACE);
      }
    });
    peer.on('connection', (conn) => this.accept(conn));
    peer.on('disconnected', () => {
      if (peer !== this.peer || this.stopped) return;
      this.setOnline(false);
      this.recover(2000);
    });
    peer.on('error', (err) => {
      if (peer !== this.peer || this.stopped) return;
      if (err.type === 'browser-incompatible') {
        this.fatal = 'Ez a böngésző nem támogatja a WebRTC-t. Nyisd meg a TV oldalt egy laptopon, és kösd a TV-re.';
        return this.changed();
      }
      if (err.type === 'unavailable-id') {
        // Another TV somewhere already has this code: keep the game, take a new code.
        peer.destroy();
        this.code = newCode();
        this.token = randomId();
        this.changed();
        return this.openPeer();
      }
      if (err.type === 'peer-unavailable') return; // only relevant to phones
      this.setOnline(false);
      this.recover(3000);
    });
  }

  // Get back onto the PeerJS server (after a network drop). Phones already connected stay connected.
  recover(delay) {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      if (this.stopped) return;
      const peer = this.peer;
      if (peer.destroyed) return this.openPeer();
      if (!peer.disconnected) return;
      try {
        peer.reconnect();
      } catch {
        this.openPeer();
      }
    }, delay);
  }

  setOnline(online) {
    if (this.online === online) return;
    this.online = online;
    this.onChange();
  }

  // ---- phone connections ----

  accept(conn) {
    const link = { conn, playerId: null, lastSeen: Date.now(), closed: false };
    conn.on('open', () => {
      link.lastSeen = Date.now();
      this.links.add(link);
    });
    conn.on('data', (msg) => {
      link.lastSeen = Date.now();
      this.handle(link, msg);
    });
    conn.on('close', () => this.drop(link));
    conn.on('error', () => this.drop(link));
  }

  drop(link) {
    if (link.closed) return;
    link.closed = true;
    this.links.delete(link);
    link.conn.close();
    const id = link.playerId;
    if (id && this.byPlayer.get(id) === link) {
      this.byPlayer.delete(id);
      this.game.disconnect(id);
      this.changed();
    }
  }

  send(link, msg) {
    if (link.conn?.open) link.conn.send(msg);
  }

  heartbeat() {
    const now = Date.now();
    for (const link of this.links) {
      if (now - link.lastSeen > DEAD_AFTER) this.drop(link);
      else this.send(link, { type: 'ping' });
    }
    if (now - this.savedAt > 60000) this.save(); // keeps a long-running game from looking abandoned
  }

  // After a reload: whoever hasn't reconnected by now is treated like a dropped phone.
  dropAbsent() {
    for (const p of [...this.game.players.values()]) {
      if (p.connected && !this.byPlayer.has(p.id)) this.game.disconnect(p.id);
    }
    this.changed();
  }

  // ---- game messages (from phones, and from the TV's own buttons) ----

  handle(link, msg) {
    if (!msg || typeof msg !== 'object' || msg.type === 'ping' || !this.game) return;
    const game = this.game;
    try {
      switch (msg.type) {
        case 'join': {
          const id = String(msg.id ?? '').slice(0, 64);
          if (!id || link === this.tv) throw new GameError('Hiányzó azonosító.');
          game.join(id, msg.name);
          // Same player on a new connection (reconnect, or another tab): the new one wins.
          const old = this.byPlayer.get(id);
          if (old && old !== link) {
            old.playerId = null;
            this.send(old, { type: 'replaced' });
            setTimeout(() => this.drop(old), 500);
          }
          link.playerId = id;
          this.byPlayer.set(id, link);
          this.send(link, { type: 'joined', id, room: this.code });
          break;
        }
        case 'leave':
          if (link.playerId) {
            game.leave(link.playerId);
            this.byPlayer.delete(link.playerId);
            link.playerId = null;
          }
          break;
        case 'submit':
          game.submit(requirePlayer(link), msg.cards);
          break;
        case 'swap':
          game.swapHand(requirePlayer(link));
          break;
        case 'vote':
          game.vote(requirePlayer(link), msg.entryId);
          break;
        case 'start':
          game.start();
          break;
        case 'skip':
          game.skip();
          break;
        case 'next':
          game.next();
          break;
        case 'mode':
          game.setMode(msg.mode);
          break;
        case 'menu':
          game.toLobby();
          break;
        default:
          return;
      }
    } catch (err) {
      if (err instanceof GameError) this.send(link, { type: 'error', message: err.message, action: msg.type });
      else console.error(err);
    }
    this.changed();
  }

  // Save, and send everyone their view of the game.
  changed() {
    if (!this.game) return;
    this.save();
    for (const link of this.links) {
      if (link.playerId) {
        this.send(link, { type: 'state', state: { ...this.game.playerView(link.playerId), room: this.code } });
      }
    }
    this.onChange();
  }

  save() {
    if (!this.persist) return;
    this.savedAt = Date.now();
    try {
      const saved = { code: this.code, token: this.token, savedAt: this.savedAt, game: this.game.snapshot() };
      localStorage.setItem(SAVE_KEY, JSON.stringify(saved));
    } catch {}
  }

  view() {
    return this.game ? { ...this.game.publicView(), room: this.code } : null;
  }
}

function requirePlayer(link) {
  if (!link.playerId) throw new GameError('Előbb csatlakozz a játékhoz.');
  return link.playerId;
}

// For the TV page: runs the host and exposes the TV's view of the game.
export function useHost() {
  const [view, setView] = useState({ state: null, connected: false, fatal: null });
  const hostRef = useRef(null);

  useEffect(() => {
    const host = new Host(() => setView({ state: host.view(), connected: host.online, fatal: host.fatal }));
    hostRef.current = host;
    return () => host.stop();
  }, []);

  const send = useCallback((msg) => hostRef.current?.handle(hostRef.current.tv, msg), []);
  return { ...view, send };
}
