import { useEffect, useState } from 'react';
import { useClient } from './net/client.js';
import { AnswerText, BlackCard, isQuestion, WhiteCard } from './cards.jsx';
import { NAME_MAX } from './game/game.js';
import { modeInfo, useModeTheme } from './modes.js';

const store = {
  get: (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v);
    } catch {}
  },
};

// crypto.randomUUID needs HTTPS, which local testing over the LAN doesn't have.
function playerId() {
  let id = store.get('fl.id');
  if (!id) {
    id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    store.set('fl.id', id);
  }
  return id;
}

// The QR code on the TV opens /?r=CODE: remember the code and tidy the address bar.
function initialRoom() {
  const fromUrl = new URLSearchParams(location.search).get('r');
  if (fromUrl) {
    store.set('fl.room', fromUrl.toUpperCase());
    // A new room means a new game: ask for the name again instead of auto-joining the old one.
    store.set('fl.joined', null);
    history.replaceState(null, '', location.pathname);
  }
  return store.get('fl.room') ?? '';
}

export default function Phone() {
  const [id] = useState(playerId);
  const [room, setRoom] = useState(initialRoom);
  const [name, setName] = useState(() => store.get('fl.name') ?? '');
  // The room to connect to: set by joining, and kept across reloads so the player rejoins automatically.
  const [target, setTarget] = useState(() => {
    const code = store.get('fl.room');
    return code && store.get('fl.joined') === code ? code : null;
  });
  const game = useClient(target, (send) => {
    // Rejoin automatically after a reconnect (screen lock, refresh).
    const saved = store.get('fl.name');
    const code = store.get('fl.room');
    if (saved && code && store.get('fl.joined') === code) send({ type: 'join', id, name: saved, room: code });
  });
  const { state, error, setError, connected, replaced, send } = game;
  useModeTheme(state?.mode);

  // A rejected join (e.g. name taken) sends the player back to the name form;
  // a room that doesn't exist (or whose TV is gone) also stops the connection attempts.
  useEffect(() => {
    if (error?.action === 'join' || error?.action === 'room') store.set('fl.joined', null);
    if (error?.action === 'room') setTarget(null);
  }, [error]);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 4000);
    return () => clearTimeout(t);
  }, [error, setError]);

  const me = state?.me;
  const join = (e) => {
    e.preventDefault();
    const n = name.trim();
    const code = room.trim().toUpperCase();
    if (!n || code.length !== 4) return;
    store.set('fl.name', n);
    store.set('fl.room', code);
    store.set('fl.joined', code);
    setError(null);
    if (target === code && connected) send({ type: 'join', id, name: n, room: code });
    else setTarget(code); // connects to that TV, then joins (see useClient above)
  };
  const leave = () => {
    send({ type: 'leave' });
    store.set('fl.joined', null);
    setTimeout(() => location.reload(), 300); // give the message time to reach the TV
  };

  if (replaced) {
    return (
      <Screen>
        <p className="center muted">Ez a játékos egy másik lapon/eszközön nyílt meg.</p>
        <button className="btn" onClick={() => location.reload()}>Folytatás itt</button>
      </Screen>
    );
  }

  const props = { state, send, brand: modeInfo(state?.mode).brand };
  const players = state?.kind === 'players';
  return (
    <Screen me={me} connecting={!!target && !connected} error={error}>
      {!me ? (
        <form className="join" onSubmit={join}>
          <h1 className="logo">Fekete<br />Lap</h1>
          <label htmlFor="room">Szoba kód (a TV-n látod)</label>
          <input
            id="room"
            className="room-input"
            value={room}
            onChange={(e) => setRoom(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))}
            maxLength={4}
            autoComplete="off"
            autoCapitalize="characters"
            placeholder="ABCD"
          />
          <label htmlFor="name">A neved</label>
          <input
            id="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={NAME_MAX}
            autoComplete="nickname"
            placeholder="pl. Béla"
            autoFocus={!!room}
          />
          <button className="btn" disabled={!name.trim() || room.length !== 4 || (!!target && !connected)}>
            {target && !connected ? 'Csatlakozás…' : 'Csatlakozás'}
          </button>
          {state && state.phase !== 'lobby' && <p className="muted center">A játék már megy, beszállhatsz menet közben.</p>}
        </form>
      ) : state.phase === 'lobby' ? (
        <Lobby {...props} leave={leave} />
      ) : state.phase === 'submitting' ? (
        <Submit key={state.roundNo} {...props} />
      ) : state.phase === 'voting' ? (
        players ? <VotePlayer key={state.roundNo} {...props} /> : <Vote key={state.roundNo} {...props} />
      ) : state.phase === 'results' ? (
        players ? <ResultsPlayer {...props} /> : <Results {...props} />
      ) : (
        <GameOver {...props} leave={leave} />
      )}
    </Screen>
  );
}

function Screen({ me, connecting = false, error, children }) {
  return (
    <div className="phone">
      {me && (
        <header className="phone-head">
          <span className="who">{me.name}</span>
          <span className="score">{me.score} pont</span>
        </header>
      )}
      {connecting && <div className="banner">Kapcsolódás a TV-hez…</div>}
      {error && <div className="banner error">{error.message}</div>}
      <main className="phone-main">{children}</main>
    </div>
  );
}

function Lobby({ state, send, leave }) {
  const online = state.players.filter((p) => p.connected);
  const enough = online.length >= state.minPlayers;
  const mode = modeInfo(state.mode);
  return (
    <div className="stack">
      <div className="mode-banner">
        <span className="mode-tag">{mode.tag}</span>
        <h2>{mode.title}</h2>
        <p>{mode.desc}</p>
        <small>A játékot a TV-n lehet választani.</small>
      </div>
      <h3>Játékosok</h3>
      <ul className="names">
        {online.map((p) => (
          <li key={p.id}>{p.name}{p.id === state.me.id && ' (te)'}</li>
        ))}
      </ul>
      <button className="btn" disabled={!enough} onClick={() => send({ type: 'start' })}>
        Játék indítása
      </button>
      {!enough && <p className="muted center">Legalább {state.minPlayers} játékos kell.</p>}
      <p className="muted center">Aki elsőnek eléri a {state.target} pontot, nyer.</p>
      <button className="link" onClick={leave}>Kilépés</button>
    </div>
  );
}

function Waiting({ done, total, label, send }) {
  return (
    <div className="waiting">
      <p className="big">{label}</p>
      <p className="muted">{done}/{total} kész</p>
      {done >= 2 && done < total && (
        <button className="link" onClick={() => send({ type: 'skip' })}>Ne várjunk tovább a többiekre</button>
      )}
    </div>
  );
}

// Trade the whole hand for new cards, once per game. Asks for a second tap, since it can't be undone.
function SwapButton({ onSwap }) {
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const t = setTimeout(() => setSure(false), 4000);
    return () => clearTimeout(t);
  }, [sure]);
  return (
    <button className="btn ghost" onClick={() => (sure ? onSwap() : setSure(true))}>
      {sure ? 'Biztos? Csak egyszer cserélhetsz!' : 'Összes lapom cseréje (1×)'}
    </button>
  );
}

function Submit({ state, send, brand }) {
  const { black, me } = state;
  const [picked, setPicked] = useState([]); // hand indexes, in order
  const online = state.players.filter((p) => p.connected).length;

  if (me.submitted) {
    return (
      <div className="stack">
        <BlackCard black={black} answers={me.submitted} size="small" brand={brand} />
        <Waiting label="Beadva! Várjuk a többieket…" done={state.submittedCount} total={online} send={send} />
      </div>
    );
  }

  const toggle = (i) =>
    setPicked((cur) =>
      cur.includes(i) ? cur.filter((x) => x !== i) : cur.length < black.pick ? [...cur, i] : black.pick === 1 ? [i] : cur,
    );
  const ready = picked.length === black.pick;

  return (
    <div className="stack">
      <BlackCard black={black} answers={picked.map((i) => me.hand[i])} size="small" brand={brand} />
      {black.pick > 1 && (
        <div className="warn" role="alert">
          <strong>Figyelem! Ez a kártya {black.pick} választ kér.</strong>
          <br />
          Válassz {black.pick} lapot abban a sorrendben, ahogy a mondatba kerülnek ({picked.length}/{black.pick}).
        </div>
      )}
      {me.canSwap && (
        <SwapButton
          onSwap={() => {
            setPicked([]);
            send({ type: 'swap' });
          }}
        />
      )}
      <div className="hand">
        {me.hand.map((text, i) => {
          const order = picked.indexOf(i);
          return (
            <WhiteCard
              key={text}
              text={text}
              className={order >= 0 ? 'selected' : ''}
              badge={order >= 0 && black.pick > 1 ? order + 1 : null}
              onClick={() => toggle(i)}
            />
          );
        })}
      </div>
      <div className="sticky-action">
        <button className="btn" disabled={!ready} onClick={() => send({ type: 'submit', cards: picked })}>
          {ready ? 'Beadom' : black.pick > 1 ? `Még ${black.pick - picked.length} lapot válassz!` : 'Válassz egy lapot'}
        </button>
      </div>
    </div>
  );
}

function Vote({ state, send, brand }) {
  const { black, me, entries } = state;
  const [choice, setChoice] = useState(null);
  const online = state.players.filter((p) => p.connected).length;

  if (me.votedFor) {
    const e = entries.find((x) => x.id === me.votedFor);
    return (
      <div className="stack">
        <p className="muted center">A szavazatod:</p>
        <div className="card white answer">
          <span className="badge">{e.id}</span>
          <div className="card-text"><AnswerText black={black} answers={e.cards} /></div>
        </div>
        <Waiting label="Szavazat leadva!" done={state.votedCount} total={online} send={send} />
      </div>
    );
  }

  return (
    <div className="stack">
      {isQuestion(black) && <BlackCard black={black} size="small" brand={brand} />}
      <h2>Melyik a legviccesebb?</h2>
      <div className="hand">
        {entries.map((e) => {
          const mine = e.id === me.myEntryId;
          return (
            <button
              key={e.id}
              className={`card white answer ${choice === e.id ? 'selected' : ''} ${mine ? 'mine' : ''}`}
              disabled={mine}
              onClick={() => setChoice(e.id)}
            >
              <span className="badge">{e.id}</span>
              <div className="card-text"><AnswerText black={black} answers={e.cards} /></div>
              {mine && <div className="tag">a te válaszod</div>}
            </button>
          );
        })}
      </div>
      <div className="sticky-action">
        <button className="btn" disabled={!choice} onClick={() => send({ type: 'vote', entryId: choice })}>
          {choice ? `Szavazok: ${choice}` : 'Válassz egy választ'}
        </button>
      </div>
    </div>
  );
}

// "Most likely": the answers are the players themselves (voting for yourself is allowed).
function VotePlayer({ state, send, brand }) {
  const { black, me, entries } = state;
  const [choice, setChoice] = useState(null);
  const online = state.players.filter((p) => p.connected).length;

  if (me.votedFor) {
    const e = entries.find((x) => x.id === me.votedFor);
    return (
      <div className="stack">
        <BlackCard black={black} size="small" brand={brand} />
        <p className="muted center">A szavazatod:</p>
        <div className="card white name-card selected"><div className="card-text">{e.cards[0]}</div></div>
        <Waiting label="Szavazat leadva!" done={state.votedCount} total={online} send={send} />
      </div>
    );
  }

  return (
    <div className="stack">
      <BlackCard black={black} size="small" brand={brand} />
      <div className="hand">
        {entries.map((e) => (
          <button
            key={e.id}
            className={`card white name-card ${choice === e.id ? 'selected' : ''}`}
            onClick={() => setChoice(e.id)}
          >
            <div className="card-text">{e.cards[0]}</div>
            {e.id === me.myEntryId && <div className="tag">te</div>}
          </button>
        ))}
      </div>
      <div className="sticky-action">
        <button className="btn" disabled={!choice} onClick={() => send({ type: 'vote', entryId: choice })}>
          {choice ? `Szavazok: ${entries.find((e) => e.id === choice).cards[0]}` : 'Válassz valakit'}
        </button>
      </div>
    </div>
  );
}

function Results({ state, send, brand }) {
  const { me, entries, black } = state;
  const mine = entries.find((e) => e.id === me.myEntryId);
  const winners = entries.filter((e) => e.winner);
  return (
    <div className="stack">
      {isQuestion(black) && <BlackCard black={black} size="small" brand={brand} />}
      <h2>{mine?.winner ? 'Nyertél! +1 pont' : 'A kör nyertese'}</h2>
      {winners.map((e) => (
        <div key={e.id} className="card white answer winner">
          <div className="card-text"><AnswerText black={black} answers={e.cards} /></div>
          <div className="tag">{e.playerName} · {e.votes} szavazat</div>
        </div>
      ))}
      {winners.length === 0 && <p className="muted center">Senki sem kapott szavazatot.</p>}
      <Scores players={state.players} meId={me.id} />
      <NextButton state={state} send={send} />
    </div>
  );
}

function ResultsPlayer({ state, send, brand }) {
  const { me, entries, black } = state;
  const winners = entries.filter((e) => e.winner);
  const scored = state.scorers.includes(me.name);
  return (
    <div className="stack">
      <BlackCard black={black} size="small" brand={brand} />
      <h2>{winners.map((e) => e.cards[0]).join(', ') || 'Senki'}</h2>
      <p className="big">{scored ? 'Eltaláltad! +1 pont' : 'Most nem találtad el.'}</p>
      <Scores players={state.players} meId={me.id} />
      <NextButton state={state} send={send} />
    </div>
  );
}

function NextButton({ state, send }) {
  return (
    <button className="btn" onClick={() => send({ type: 'next' })}>
      {state.gameOver ? 'Végeredmény' : 'Következő kör'}
    </button>
  );
}

function GameOver({ state, send, leave }) {
  return (
    <div className="stack">
      <h2 className="center">Vége a játéknak!</h2>
      <p className="big center">
        {state.champions.join(' és ')} {state.champions.length > 1 ? 'nyertek' : 'nyert'}!
      </p>
      <Scores players={state.players} meId={state.me.id} />
      <button className="btn" onClick={() => send({ type: 'start' })}>Új játék</button>
      <p className="muted center">Másik játékot a TV-n választhattok.</p>
      <button className="link" onClick={leave}>Kilépés</button>
    </div>
  );
}

function Scores({ players, meId }) {
  return (
    <ol className="scores">
      {players.map((p) => (
        <li key={p.id} className={p.id === meId ? 'me' : ''}>
          <span>{p.name}</span>
          <span>{p.score}</span>
        </li>
      ))}
    </ol>
  );
}
