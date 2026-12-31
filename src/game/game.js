// Game rules and state. Pure logic: no networking, so it can be tested on its own.
// It runs in the TV's browser (see src/net/host.js).

export const HAND_SIZE = 10;
export const TARGET_SCORE = 7;
export const MIN_PLAYERS = 2;
export const NAME_MAX = 21;
// With fewer real answers than this, a random card from the deck joins the vote,
// so a 2-player game still has a real choice (otherwise each can only vote for the other).
export const RANDO_BELOW = 3;
export const RANDO_ID = '__rando';
export const RANDO_NAME = 'Véletlen lap a pakliból';

// kind 'cards': fill the black card from your hand, then vote on the answers.
// kind 'players': the prompt asks about the group, everyone votes for a player.
export const MODES = {
  classic: { kind: 'cards' },
  spicy: { kind: 'cards' },
  english: { kind: 'cards' },
  likely: { kind: 'players' },
};

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function shuffle(arr, rng = Math.random) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export class Game {
  // decks: { [mode]: { black: [{text, pick}], white: [string] } }; 'players' modes need only black.
  constructor(decks, rng = Math.random) {
    this.decks = decks;
    this.rng = rng;
    this.mode = 'classic';
    this.players = new Map(); // id -> { id, name, score, hand, swapped, connected }
    this.phase = 'lobby'; // lobby | submitting | voting | results | gameover
    this.round = null;
    this.roundNo = 0;
    this.blackDeck = [];
    this.whiteDeck = [];
    this.whiteDiscard = [];
  }

  get kind() {
    return MODES[this.mode].kind;
  }

  // ---- players ----

  join(id, rawName) {
    const name = String(rawName ?? '').trim().slice(0, NAME_MAX);
    if (!name) throw new GameError('Adj meg egy nevet!');
    const taken = [...this.players.values()].find(
      (p) => p.id !== id && p.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) throw new GameError('Ez a név már foglalt.');
    let p = this.players.get(id);
    if (p) {
      p.name = name;
      p.connected = true;
    } else {
      p = { id, name, score: 0, hand: [], swapped: false, connected: true };
      this.players.set(id, p);
      if (this.phase !== 'lobby') this.refill(p);
    }
    return p;
  }

  disconnect(id) {
    const p = this.players.get(id);
    if (!p) return;
    // In the lobby nothing is lost, so just drop them; they re-join on reconnect.
    if (this.phase === 'lobby') this.players.delete(id);
    else p.connected = false;
    this.checkProgress();
  }

  leave(id) {
    const p = this.players.get(id);
    if (!p) return;
    this.whiteDiscard.push(...p.hand);
    this.players.delete(id);
    if (this.phase === 'submitting') {
      const sub = this.round.submissions.get(id);
      if (sub) this.whiteDiscard.push(...sub);
      this.round.submissions.delete(id);
    }
    if (this.phase === 'voting') this.round.votes.delete(id);
    this.checkProgress();
  }

  activePlayers() {
    return [...this.players.values()].filter((p) => p.connected);
  }

  // ---- decks ----

  drawWhite() {
    if (!this.whiteDeck.length) {
      this.whiteDeck = shuffle(this.whiteDiscard, this.rng);
      this.whiteDiscard = [];
    }
    return this.whiteDeck.pop();
  }

  drawBlack() {
    if (!this.blackDeck.length) this.blackDeck = shuffle(this.decks[this.mode].black, this.rng);
    return this.blackDeck.pop();
  }

  refill(p) {
    if (this.kind !== 'cards') return;
    while (p.hand.length < HAND_SIZE) {
      const c = this.drawWhite();
      if (c === undefined) break;
      p.hand.push(c);
    }
  }

  // ---- flow ----

  setMode(mode) {
    if (!MODES[mode]) throw new GameError('Ismeretlen játékmód.');
    if (this.phase !== 'lobby' && this.phase !== 'gameover') throw new GameError('Játék közben nem lehet módot váltani.');
    this.mode = mode;
    if (this.phase === 'gameover') this.toLobby();
  }

  // Back to the main menu (from anywhere): keeps the players, drops the current game.
  toLobby() {
    for (const p of [...this.players.values()]) {
      if (!p.connected) this.players.delete(p.id);
      else {
        p.score = 0;
        p.hand = [];
        p.swapped = false;
      }
    }
    this.round = null;
    this.roundNo = 0;
    this.phase = 'lobby';
  }

  start() {
    if (this.phase !== 'lobby' && this.phase !== 'gameover') throw new GameError('A játék már megy.');
    if (this.activePlayers().length < MIN_PLAYERS) {
      throw new GameError(`Legalább ${MIN_PLAYERS} játékos kell.`);
    }
    // Drop anyone who left during the previous game.
    for (const p of [...this.players.values()]) if (!p.connected) this.players.delete(p.id);
    const deck = this.decks[this.mode];
    this.blackDeck = shuffle(deck.black, this.rng);
    this.whiteDeck = shuffle(deck.white ?? [], this.rng);
    this.whiteDiscard = [];
    this.roundNo = 0;
    for (const p of this.players.values()) {
      p.score = 0;
      p.hand = [];
      p.swapped = false;
      this.refill(p);
    }
    this.newRound();
  }

  newRound() {
    this.roundNo++;
    this.round = {
      black: this.drawBlack(),
      submissions: new Map(),
      entries: [],
      votes: new Map(),
      winners: [],
      scorers: [],
    };
    if (this.kind === 'players') {
      // Everyone currently here is an answer; no cards to play, straight to voting.
      const here = this.activePlayers().sort((a, b) => a.name.localeCompare(b.name, 'hu'));
      this.round.entries = here.map((p, i) => ({ id: LETTERS[i], playerId: p.id, cards: [p.name], votes: 0 }));
      this.phase = 'voting';
    } else {
      this.phase = 'submitting';
    }
  }

  submit(id, indexes) {
    if (this.phase !== 'submitting') throw new GameError('Most nem lehet lapot beadni.');
    const p = this.players.get(id);
    if (!p) throw new GameError('Ismeretlen játékos.');
    if (this.round.submissions.has(id)) throw new GameError('Már beadtad a lapjaidat.');
    const pick = this.round.black.pick;
    if (!Array.isArray(indexes) || indexes.length !== pick || new Set(indexes).size !== pick) {
      throw new GameError(pick === 1 ? 'Válassz egy lapot!' : `Pontosan ${pick} lapot kell választanod!`);
    }
    if (indexes.some((i) => !Number.isInteger(i) || i < 0 || i >= p.hand.length)) {
      throw new GameError('Érvénytelen lap.');
    }
    const cards = indexes.map((i) => p.hand[i]);
    p.hand = p.hand.filter((_, i) => !indexes.includes(i));
    this.round.submissions.set(id, cards);
    this.checkProgress();
  }

  // Once per game, a player can trade their whole hand for new cards (before submitting in a round).
  swapHand(id) {
    if (this.kind !== 'cards' || this.phase !== 'submitting') throw new GameError('Most nem lehet lapokat cserélni.');
    const p = this.players.get(id);
    if (!p) throw new GameError('Ismeretlen játékos.');
    if (this.round.submissions.has(id)) throw new GameError('Már beadtad a lapjaidat.');
    if (p.swapped) throw new GameError('Ebben a játékban már cseréltél lapokat.');
    if (this.whiteDeck.length + this.whiteDiscard.length < HAND_SIZE) {
      throw new GameError('Nincs elég lap a pakliban a cseréhez.');
    }
    // Draw first, discard after: none of the old cards can come straight back.
    const old = p.hand;
    p.hand = [];
    this.refill(p);
    this.whiteDiscard.push(...old);
    p.swapped = true;
  }

  vote(id, entryId) {
    if (this.phase !== 'voting') throw new GameError('Most nem lehet szavazni.');
    if (!this.players.has(id)) throw new GameError('Ismeretlen játékos.');
    if (this.round.votes.has(id)) throw new GameError('Már szavaztál.');
    const entry = this.round.entries.find((e) => e.id === entryId);
    if (!entry) throw new GameError('Érvénytelen válasz.');
    // Voting for yourself is part of the fun in "most likely", not in the card games.
    if (this.kind === 'cards' && entry.playerId === id) throw new GameError('Magadra nem szavazhatsz!');
    this.round.votes.set(id, entryId);
    this.checkProgress();
  }

  // Move on without waiting for players who are idle (but still connected).
  skip() {
    if (this.phase === 'submitting') {
      if (this.round.submissions.size < 2) throw new GameError('Legalább 2 beadott válasz kell.');
      this.startVoting();
    } else if (this.phase === 'voting') {
      if (this.round.votes.size < 1) throw new GameError('Még senki sem szavazott.');
      this.tally();
    }
  }

  next() {
    if (this.phase !== 'results') return;
    if (this.round.gameOver) this.phase = 'gameover';
    else this.newRound();
  }

  checkProgress() {
    const active = this.activePlayers();
    if (this.phase === 'submitting') {
      const allIn = active.every((p) => this.round.submissions.has(p.id));
      if (allIn && this.round.submissions.size >= 2) this.startVoting();
    } else if (this.phase === 'voting') {
      // In the card games a player can't vote if their own answer is the only one.
      const canVote = (p) => this.kind === 'players' || this.round.entries.some((e) => e.playerId !== p.id);
      const allIn = active.filter(canVote).every((p) => this.round.votes.has(p.id));
      if (allIn && this.round.votes.size >= 1) this.tally();
    }
  }

  startVoting() {
    const real = [...this.round.submissions.entries()];
    if (real.length < RANDO_BELOW) {
      const cards = [];
      for (let i = 0; i < this.round.black.pick; i++) cards.push(this.drawWhite());
      real.push([RANDO_ID, cards.filter((c) => c !== undefined)]);
    }
    const subs = shuffle(real, this.rng);
    this.round.entries = subs.map(([playerId, cards], i) => ({ id: LETTERS[i], playerId, cards, votes: 0 }));
    this.phase = 'voting';
    this.checkProgress();
  }

  tally() {
    const r = this.round;
    for (const entryId of r.votes.values()) r.entries.find((e) => e.id === entryId).votes++;
    const max = Math.max(...r.entries.map((e) => e.votes));
    r.winners = max > 0 ? r.entries.filter((e) => e.votes === max).map((e) => e.id) : [];

    if (this.kind === 'players') {
      // "Guess the crowd": whoever voted for the most-voted person scores.
      for (const [voterId, entryId] of r.votes) {
        const p = this.players.get(voterId);
        if (p && r.winners.includes(entryId)) {
          p.score++;
          r.scorers.push(p.name);
        }
      }
    } else {
      for (const e of r.entries) {
        if (r.winners.includes(e.id)) {
          const p = this.players.get(e.playerId);
          if (p) p.score++;
        }
        this.whiteDiscard.push(...e.cards);
      }
      for (const p of this.players.values()) this.refill(p);
    }
    r.gameOver = [...this.players.values()].some((p) => p.score >= TARGET_SCORE);
    this.phase = 'results';
  }

  // ---- saving (the TV keeps the game in localStorage, so a reload doesn't end it) ----

  snapshot() {
    const r = this.round;
    return {
      mode: this.mode,
      phase: this.phase,
      roundNo: this.roundNo,
      blackDeck: this.blackDeck,
      whiteDeck: this.whiteDeck,
      whiteDiscard: this.whiteDiscard,
      players: [...this.players.values()],
      round: r && { ...r, submissions: [...r.submissions], votes: [...r.votes] },
    };
  }

  static restore(decks, s, rng) {
    const g = new Game(decks, rng);
    if (!MODES[s.mode]) throw new Error(`unknown mode ${s.mode}`);
    g.mode = s.mode;
    g.phase = s.phase;
    g.roundNo = s.roundNo;
    g.blackDeck = s.blackDeck;
    g.whiteDeck = s.whiteDeck;
    g.whiteDiscard = s.whiteDiscard;
    g.players = new Map(s.players.map((p) => [p.id, p]));
    g.round = s.round && { ...s.round, submissions: new Map(s.round.submissions), votes: new Map(s.round.votes) };
    return g;
  }

  // ---- views sent to clients ----

  entryName(e) {
    if (e.playerId === RANDO_ID) return RANDO_NAME;
    return this.players.get(e.playerId)?.name ?? e.cards[0] ?? '(kilépett)';
  }

  publicView() {
    const r = this.round;
    const reveal = this.phase === 'results' || this.phase === 'gameover';
    const players = [...this.players.values()]
      .map((p) => ({
        id: p.id,
        name: p.name,
        score: p.score,
        connected: p.connected,
        submitted: !!r && this.phase === 'submitting' && r.submissions.has(p.id),
        voted: !!r && this.phase === 'voting' && r.votes.has(p.id),
      }))
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'hu'));
    const top = Math.max(0, ...players.map((p) => p.score));
    const votersOf = (entryId) =>
      [...(r?.votes ?? [])]
        .filter(([, eid]) => eid === entryId)
        .map(([vid]) => this.players.get(vid)?.name)
        .filter(Boolean);
    return {
      mode: this.mode,
      kind: this.kind,
      phase: this.phase,
      target: TARGET_SCORE,
      minPlayers: MIN_PLAYERS,
      roundNo: this.roundNo,
      players,
      black: r && this.phase !== 'lobby' ? r.black : null,
      submittedCount: r ? r.submissions.size : 0,
      votedCount: r ? r.votes.size : 0,
      entries:
        r && this.phase !== 'submitting' && this.phase !== 'lobby'
          ? r.entries.map((e) => ({
              id: e.id,
              cards: e.cards,
              votes: reveal ? e.votes : undefined,
              playerName: reveal ? this.entryName(e) : undefined,
              winner: reveal ? r.winners.includes(e.id) : undefined,
              // Who voted for whom is revealed only in the "most likely" game.
              voters: reveal && this.kind === 'players' ? votersOf(e.id) : undefined,
            }))
          : [],
      scorers: reveal ? r?.scorers ?? [] : [],
      gameOver: !!r?.gameOver,
      champions: this.phase === 'gameover' ? players.filter((p) => p.score === top).map((p) => p.name) : [],
    };
  }

  playerView(id) {
    const p = this.players.get(id);
    const view = this.publicView();
    if (!p) return { ...view, me: null };
    const r = this.round;
    const inRound = r && this.phase !== 'lobby';
    return {
      ...view,
      me: {
        id: p.id,
        name: p.name,
        score: p.score,
        hand: p.hand,
        canSwap: this.kind === 'cards' && !p.swapped,
        submitted: inRound ? r.submissions.get(id) ?? null : null,
        myEntryId: inRound ? r.entries.find((e) => e.playerId === id)?.id ?? null : null,
        votedFor: inRound ? r.votes.get(id) ?? null : null,
      },
    };
  }
}

export class GameError extends Error {}
