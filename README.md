# Fekete Lap

Party card game. One screen (the TV) shows the black card and the results; everyone plays on their phone. Players can be on any network: home WiFi, someone else's WiFi or mobile data.

Each TV opens its own **room** with a 4-letter code, shown on the TV. Scanning the TV's QR code joins that room directly; otherwise players type the code on their phone.

## How it works

There is no game server. The site is plain static files on GitHub Pages, and **the TV's browser runs the game**. Phones connect straight to the TV over WebRTC (with [PeerJS](https://peerjs.com)):

- PeerJS's free public server only introduces the phones to the TV by room code; the game itself goes directly between them.
- When a direct connection isn't possible (some mobile networks, strict office or school WiFi), PeerJS's free relay servers carry it instead.
- The TV saves the game in its browser, so reloading the TV page, or restarting its browser, picks the game back up with the same room code. Phones reconnect by themselves.

What this means in practice:

- **Keep the TV page open.** If it is closed for good, the game ends. Phones fall back to the join screen after about a minute.
- Every device needs internet, including the TV.
- The TV needs a browser with WebRTC; recent smart TV browsers usually have it. If yours doesn't, the TV page says so: open it on a laptop connected to the TV instead.
- PeerJS's free servers have no uptime guarantee. If phones can't join for a while, try again later.

## Putting it online (GitHub Pages)

1. On a free GitHub account the repository must be **public** for Pages (Settings → General → Danger Zone → Change visibility). The Pages site itself is always public.
2. Settings → Pages → Build and deployment → Source: **GitHub Actions**.
3. Push to `main`. `.github/workflows/pages.yml` builds the game and publishes it; the Actions tab shows progress. Every later push redeploys automatically.
4. Open `https://<user>.github.io/<repo>/tv` on the TV, for example `https://faberbenjamin.github.io/fekete-lap/tv`.
5. Phones scan the QR code on the TV, or open `https://<user>.github.io/<repo>` and type the room code.

A new deploy doesn't end games in progress: the TV keeps running the version it loaded.

## Games

Pick one on the TV home screen. "← Főmenü" on the TV (press twice) goes back to it mid-game.

| Game | Cards | Look |
|---|---|---|
| Fekete Lap | Hungarian original (PDF + extras) | black & white |
| Pikáns | sexual cards only, 18+ | deep red |
| Black Card | English translation of the original (app text stays Hungarian) | navy |
| Ki a legvalószínűbb? | prompts about the group; the answers are the players' names | purple |

In "Ki a legvalószínűbb?" there are no hands: everyone votes for a player (themselves included), the TV reveals who voted for whom, and everyone who voted for the most-voted person scores 1 point.

## Rules (card games)

- Each player has 10 white cards and draws back up to 10 after every round.
- Once per game, each player can swap their whole hand for new cards, before submitting in a round.
- When everyone has submitted, the TV shows the answers anonymously and everyone votes on their phone. Nobody can vote for their own answer.
- The answer(s) with the most votes get 1 point each; tied answers all score. First to 7 points wins.
- Works from 2 players. With fewer than 3 answers in a round, a random card from the deck joins the vote anonymously; if it wins, no one scores for it.
- For pick-2 cards, the phone shows a warning and players choose 2 cards in the order they go into the sentence.
- If a phone locks or refreshes, the player rejoins automatically with the same hand.
- "Ne várjunk tovább" skips players who are stalling, once at least 2 answers are in.

## Cards

- `cards/pdf-black.json`, `cards/pdf-white.json`: extracted from the PDFs with `npm run cards`, which expects the PDFs one folder up.
- `cards/extra.json`: extra cards for the original.
- `cards/spicy.json`, `cards/en.json`, `cards/likely.json`: the other games' decks.

The decks are built into the site: edit any of them, then push to redeploy. A game already running on a TV keeps its old deck until the TV page is reloaded and a new game starts.

## Code

- `src/game/game.js`: the rules (no networking).
- `src/net/host.js`: the TV side. Runs the game, accepts phones and saves the game.
- `src/net/client.js`: the phone side. Connects to the TV and reconnects after a screen lock.
- `src/Tv.jsx`, `src/Phone.jsx`: the screens.

## Development

```
npm install
npm run dev
```

Open `http://localhost:5173/tv` on the laptop. The QR code on the TV page points at the laptop's WiFi address, so phones on the same WiFi can test against it. Allow Node.js through Windows Firewall on private networks the first time. Even in development, devices find each other through the PeerJS server, so the laptop needs internet.

`npm run preview` builds the site and serves the result, the way GitHub Pages will.
