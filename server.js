const express = require('express');
const path = require('path');
const crypto = require('crypto');
const {
  MAX_ATTEMPTS,
  GRID_SIZE,
  SHIP_SPECS,
  createInitialState,
  generateRandomFleet,
  startPlayersSetup,
  placePlayerFleet,
  processAttack,
  getSanitizedState,
} = require('./gameEngine');

const app = express();
const PORT = process.env.PORT || 3000;
const LOBBY_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Local hot-seat game state
let gameState = createInitialState();

// Online 1v1 lobbies keyed by unique 6-character code
const lobbies = new Map();

function generateLobbyCode() {
  let code = '';
  do {
    code = '';
    for (let i = 0; i < 6; i += 1) {
      code += LOBBY_CHARS[Math.floor(Math.random() * LOBBY_CHARS.length)];
    }
  } while (lobbies.has(code));
  return code;
}

function generateToken() {
  return crypto.randomBytes(16).toString('hex');
}

function resolveLobbyAuth(req, res) {
  const code = String(req.params.code || '').trim().toUpperCase();
  const lobby = lobbies.get(code);
  if (!lobby) {
    res.status(404).json({ error: `Lobby "${code}" not found.` });
    return null;
  }

  const token = req.headers['x-player-token'] || req.body?.token;
  const playerIndex = lobby.tokens.indexOf(token);
  if (!token || playerIndex === -1) {
    res.status(403).json({ error: 'Invalid or missing player token for this lobby.' });
    return null;
  }

  lobby.lastActivity = Date.now();
  return { lobby, playerIndex, code };
}

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    phase: gameState.phase,
    activeLobbies: lobbies.size,
    config: {
      gridSize: GRID_SIZE,
      maxAttempts: MAX_ATTEMPTS,
      ships: SHIP_SPECS,
    },
  });
});

// ========================
// Local Hot-Seat Endpoints
// ========================

app.get('/api/state', (req, res) => {
  res.json(getSanitizedState(gameState));
});

app.post('/api/reset', (req, res) => {
  gameState = createInitialState();
  res.json(getSanitizedState(gameState));
});

app.post('/api/setup/players', (req, res) => {
  const { player1Name, player2Name } = req.body || {};
  const result = startPlayersSetup(gameState, player1Name, player2Name);
  gameState = result.state;
  res.json(getSanitizedState(gameState));
});

app.get('/api/setup/random', (req, res) => {
  res.json({ placements: generateRandomFleet() });
});

app.post('/api/setup/place', (req, res) => {
  const { playerIndex, ships } = req.body || {};
  const result = placePlayerFleet(gameState, Number(playerIndex), ships);
  if (result.error) {
    return res.status(400).json({ error: result.error });
  }
  gameState = result.state;
  res.json(getSanitizedState(gameState));
});

app.post('/api/attack', (req, res) => {
  const { playerIndex, coord } = req.body || {};
  const result = processAttack(gameState, Number(playerIndex), coord);
  if (result.error) {
    return res.status(400).json({ error: result.error });
  }
  gameState = result.state;
  res.json({
    outcome: result.outcome,
    state: getSanitizedState(gameState),
  });
});

// ========================
// Online 1v1 Lobby Endpoints
// ========================

app.post('/api/lobby/create', (req, res) => {
  const { playerName } = req.body || {};
  const code = generateLobbyCode();
  const token = generateToken();
  const state = createInitialState();
  state.phase = 'waiting';
  state.players[0].name = (typeof playerName === 'string' && playerName.trim()) || 'Player 1';

  const lobby = {
    code,
    tokens: [token, null],
    joined: [true, false],
    state,
    lastActivity: Date.now(),
  };
  lobbies.set(code, lobby);

  res.json({
    code,
    playerIndex: 0,
    token,
    joined: lobby.joined,
    state: getSanitizedState(lobby.state),
  });
});

app.post('/api/lobby/join', (req, res) => {
  const code = String(req.body?.code || '').trim().toUpperCase();
  const playerName = req.body?.playerName;

  if (!code) {
    return res.status(400).json({ error: 'Please enter a lobby code.' });
  }

  const lobby = lobbies.get(code);
  if (!lobby) {
    return res.status(404).json({ error: `Lobby "${code}" not found.` });
  }
  if (lobby.joined[1]) {
    return res.status(409).json({ error: `Lobby "${code}" is already full.` });
  }

  const token = generateToken();
  lobby.tokens[1] = token;
  lobby.joined[1] = true;
  lobby.state.players[1].name = (typeof playerName === 'string' && playerName.trim()) || 'Player 2';
  lobby.state.phase = 'setup';
  lobby.lastActivity = Date.now();

  res.json({
    code,
    playerIndex: 1,
    token,
    joined: lobby.joined,
    state: getSanitizedState(lobby.state),
  });
});

app.get('/api/lobby/:code/state', (req, res) => {
  const resolved = resolveLobbyAuth(req, res);
  if (!resolved) return;

  const { lobby, playerIndex, code } = resolved;
  res.json({
    code,
    playerIndex,
    joined: lobby.joined,
    state: getSanitizedState(lobby.state),
  });
});

app.post('/api/lobby/:code/place', (req, res) => {
  const resolved = resolveLobbyAuth(req, res);
  if (!resolved) return;

  const { lobby, playerIndex } = resolved;
  const result = placePlayerFleet(lobby.state, playerIndex, req.body?.ships, { simultaneous: true });
  if (result.error) {
    return res.status(400).json({ error: result.error });
  }
  lobby.state = result.state;
  res.json({
    code: lobby.code,
    playerIndex,
    joined: lobby.joined,
    state: getSanitizedState(lobby.state),
  });
});

app.post('/api/lobby/:code/attack', (req, res) => {
  const resolved = resolveLobbyAuth(req, res);
  if (!resolved) return;

  const { lobby, playerIndex } = resolved;
  const result = processAttack(lobby.state, playerIndex, req.body?.coord);
  if (result.error) {
    return res.status(400).json({ error: result.error });
  }
  lobby.state = result.state;
  res.json({
    code: lobby.code,
    playerIndex,
    outcome: result.outcome,
    state: getSanitizedState(lobby.state),
  });
});

app.post('/api/lobby/:code/reset', (req, res) => {
  const resolved = resolveLobbyAuth(req, res);
  if (!resolved) return;

  const { lobby, playerIndex } = resolved;
  const p1Name = lobby.state.players[0].name;
  const p2Name = lobby.state.players[1].name;
  const next = startPlayersSetup(lobby.state, p1Name, p2Name).state;
  lobby.state = next;

  res.json({
    code: lobby.code,
    playerIndex,
    joined: lobby.joined,
    state: getSanitizedState(lobby.state),
  });
});

app.listen(PORT, () => {
  console.log(`Battleship server running at http://localhost:${PORT}`);
});
