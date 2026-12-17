const COLUMNS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'];
const GRID_SIZE = 9;
const SHIP_SPECS = [
  { id: 1, name: 'Ship 1', size: 5 },
  { id: 2, name: 'Ship 2', size: 4 },
  { id: 3, name: 'Ship 3', size: 3 },
  { id: 4, name: 'Ship 4', size: 2 },
  { id: 5, name: 'Ship 5', size: 2 },
];

let gameState = null;

// Mode: 'local' | 'online'
let gameMode = 'local';
let lobbyCode = null;
let playerToken = null;
let myPlayerIndex = 0;
let pollTimer = null;

// Local placement state for the current setup player
let selectedShipId = 1;
let orientation = 'H';
let draftPlacements = new Map();
let hoverCells = [];
let hoverValid = false;

// Privacy & turn transition state (local mode)
let passCallback = null;
let turnLocked = false;

const screens = {
  menu: document.getElementById('screen-menu'),
  onlineMenu: document.getElementById('screen-online-menu'),
  lobbyWait: document.getElementById('screen-lobby-wait'),
  names: document.getElementById('screen-names'),
  placement: document.getElementById('screen-placement'),
  onlineWait: document.getElementById('screen-online-wait'),
  pass: document.getElementById('screen-pass'),
  gameplay: document.getElementById('screen-gameplay'),
  results: document.getElementById('screen-results'),
};

const btnTopReset = document.getElementById('btn-top-reset');
const lobbyBadge = document.getElementById('lobby-badge');
const modalInstructions = document.getElementById('modal-instructions');

function showScreen(name) {
  Object.entries(screens).forEach(([key, el]) => {
    el.classList.toggle('hidden', key !== name);
  });
  btnTopReset.classList.toggle('hidden', name === 'menu');
  lobbyBadge.classList.toggle('hidden', !(gameMode === 'online' && lobbyCode && name !== 'menu' && name !== 'onlineMenu'));
  if (lobbyCode) {
    lobbyBadge.textContent = `LOBBY: ${lobbyCode}`;
  }
}

async function api(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (playerToken) {
    headers['x-player-token'] = playerToken;
  }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Request failed');
  }
  return data;
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function startPolling() {
  stopPolling();
  pollTimer = setInterval(pollLobbyState, 1500);
}

async function pollLobbyState() {
  if (gameMode !== 'online' || !lobbyCode || !playerToken) {
    stopPolling();
    return;
  }
  try {
    const data = await api(`/api/lobby/${lobbyCode}/state`);
    const prevPhase = gameState?.phase;
    const prevTurn = gameState?.currentTurn;
    gameState = data.state;

    // Host waiting for friend to join
    if (!screens.lobbyWait.classList.contains('hidden')) {
      if (data.joined[1] && gameState.phase === 'setup') {
        initPlacementScreen(myPlayerIndex);
      }
      return;
    }

    // Player waiting for opponent to finish placing ships
    if (!screens.onlineWait.classList.contains('hidden')) {
      if (gameState.phase === 'playing') {
        document.getElementById('attack-feedback').classList.add('hidden');
        turnLocked = false;
        renderGameplay();
        showScreen('gameplay');
      }
      return;
    }

    // Active online gameplay
    if (!screens.gameplay.classList.contains('hidden')) {
      if (gameState.phase === 'finished') {
        stopPolling();
        renderResults();
        return;
      }
      if (prevTurn !== gameState.currentTurn || prevPhase !== gameState.phase) {
        if (gameState.currentTurn === myPlayerIndex) {
          document.getElementById('attack-feedback').classList.add('hidden');
        }
        renderGameplay();
      }
      return;
    }

    // Rematch triggered by opponent from results screen
    if (!screens.results.classList.contains('hidden') && gameState.phase === 'setup') {
      initPlacementScreen(myPlayerIndex);
    }
  } catch {
    // Ignore transient poll errors
  }
}

function parseCoord(coord) {
  const col = COLUMNS.indexOf(coord[0]);
  const row = Number(coord.slice(1)) - 1;
  return { col, row };
}

function formatCoord(col, row) {
  if (col < 0 || col >= GRID_SIZE || row < 0 || row >= GRID_SIZE) return null;
  return `${COLUMNS[col]}${row + 1}`;
}

function computeCells(startCoord, orient, size) {
  const { col, row } = parseCoord(startCoord);
  const cells = [];
  for (let i = 0; i < size; i += 1) {
    const c = orient === 'H' ? col + i : col;
    const r = orient === 'V' ? row + i : row;
    const coord = formatCoord(c, r);
    if (!coord) return null;
    cells.push(coord);
  }
  return cells;
}

function getOccupiedSet(excludeShipId = null) {
  const occupied = new Set();
  draftPlacements.forEach((p, id) => {
    if (id !== excludeShipId) {
      p.cells.forEach((c) => occupied.add(c));
    }
  });
  return occupied;
}

function showPassScreen(title, subtitle, onReady) {
  document.getElementById('pass-title').textContent = title;
  document.getElementById('pass-subtitle').textContent = subtitle;
  passCallback = onReady;
  showScreen('pass');
}

function renderShipList() {
  const list = document.getElementById('ship-list');
  list.innerHTML = '';

  SHIP_SPECS.forEach((spec) => {
    const isPlaced = draftPlacements.has(spec.id);
    const isActive = selectedShipId === spec.id;

    const li = document.createElement('li');
    li.className = `ship-item${isActive ? ' active' : ''}${isPlaced ? ' placed' : ''}`;
    li.innerHTML = `
      <span>${spec.name} (${spec.size})</span>
      <span class="ship-pips">${'<span class="ship-pip"></span>'.repeat(spec.size)}</span>
    `;
    li.addEventListener('click', () => {
      selectedShipId = spec.id;
      renderShipList();
    });
    list.appendChild(li);
  });

  document.getElementById('btn-confirm-fleet').disabled = draftPlacements.size !== SHIP_SPECS.length;
}

function renderPlacementGrid() {
  const container = document.getElementById('placement-grid');
  container.innerHTML = '';

  const occupied = getOccupiedSet();
  const hoverSet = new Set(hoverCells);

  container.appendChild(document.createElement('div'));
  COLUMNS.forEach((col) => {
    const label = document.createElement('div');
    label.className = 'grid-label';
    label.textContent = col;
    container.appendChild(label);
  });

  for (let row = 0; row < GRID_SIZE; row += 1) {
    const rowLabel = document.createElement('div');
    rowLabel.className = 'grid-label';
    rowLabel.textContent = String(row + 1);
    container.appendChild(rowLabel);

    for (let col = 0; col < GRID_SIZE; col += 1) {
      const coord = formatCoord(col, row);
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'cell';
      cell.dataset.coord = coord;
      cell.setAttribute('aria-label', coord);

      if (occupied.has(coord)) {
        cell.classList.add('cell-ship');
      }
      if (hoverSet.has(coord)) {
        cell.classList.add(hoverValid ? 'cell-preview-valid' : 'cell-preview-invalid');
      }

      cell.addEventListener('mouseenter', () => onPlacementHover(coord));
      cell.addEventListener('mouseleave', clearPlacementHover);
      cell.addEventListener('click', () => onPlacementClick(coord));
      container.appendChild(cell);
    }
  }
}

function onPlacementHover(coord) {
  const spec = SHIP_SPECS.find((s) => s.id === selectedShipId);
  if (!spec) return;

  const cells = computeCells(coord, orientation, spec.size);
  const occupied = getOccupiedSet(selectedShipId);

  if (!cells) {
    hoverCells = [coord];
    hoverValid = false;
  } else {
    hoverCells = cells;
    hoverValid = cells.every((c) => !occupied.has(c));
  }
  updatePlacementPreviewClasses();
}

function clearPlacementHover() {
  hoverCells = [];
  hoverValid = false;
  updatePlacementPreviewClasses();
}

function updatePlacementPreviewClasses() {
  const hoverSet = new Set(hoverCells);
  const cells = document.querySelectorAll('#placement-grid .cell');
  cells.forEach((cell) => {
    cell.classList.remove('cell-preview-valid', 'cell-preview-invalid');
    if (hoverSet.has(cell.dataset.coord)) {
      cell.classList.add(hoverValid ? 'cell-preview-valid' : 'cell-preview-invalid');
    }
  });
}

function onPlacementClick(coord) {
  const errorEl = document.getElementById('placement-error');
  errorEl.classList.add('hidden');

  const spec = SHIP_SPECS.find((s) => s.id === selectedShipId);
  if (!spec) return;

  const cells = computeCells(coord, orientation, spec.size);
  const occupied = getOccupiedSet(selectedShipId);

  if (!cells || !cells.every((c) => !occupied.has(c))) {
    errorEl.textContent = `Cannot place ${spec.name} at ${coord} (${orientation === 'H' ? 'Horizontal' : 'Vertical'}).`;
    errorEl.classList.remove('hidden');
    return;
  }

  draftPlacements.set(spec.id, {
    id: spec.id,
    startCoord: coord,
    orientation,
    cells,
  });

  const nextUnplaced = SHIP_SPECS.find((s) => !draftPlacements.has(s.id));
  if (nextUnplaced) {
    selectedShipId = nextUnplaced.id;
  }

  hoverCells = [];
  renderShipList();
  renderPlacementGrid();
}

function initPlacementScreen(playerIdx) {
  const player = gameState.players[playerIdx];
  document.getElementById('placement-player-title').textContent = `${player.name}: Place Your Ships`;
  document.getElementById('placement-error').classList.add('hidden');

  draftPlacements = new Map();
  selectedShipId = 1;
  orientation = 'H';
  document.getElementById('btn-orientation').textContent = 'Orientation: Horizontal (H)';

  renderShipList();
  renderPlacementGrid();
  showScreen('placement');
}

function renderGameplay() {
  const viewIdx = gameMode === 'online' ? myPlayerIndex : gameState.currentTurn;
  const player = gameState.players[viewIdx];
  const opponent = gameState.players[1 - viewIdx];
  const isMyTurn = gameMode === 'local' || gameState.currentTurn === myPlayerIndex;

  if (gameMode === 'online') {
    document.getElementById('gameplay-turn-eyebrow').textContent = isMyTurn ? 'Your Turn' : "Opponent's Turn";
    document.getElementById('gameplay-turn-name').textContent = isMyTurn
      ? `${player.name} — Fire!`
      : `Waiting for ${opponent.name}...`;
  } else {
    document.getElementById('gameplay-turn-eyebrow').textContent = 'Current Turn';
    document.getElementById('gameplay-turn-name').textContent = player.name;
  }

  document.getElementById('hud-attempts').textContent = `${player.attemptsRemaining} / ${gameState.config.maxAttempts}`;
  document.getElementById('hud-score').textContent = String(player.score);
  document.getElementById('hud-destroyed').textContent = `${player.destroyedShips} / 5`;
  document.getElementById('target-grid-label').textContent = isMyTurn
    ? `${opponent.name}'s Waters — Click a cell to attack`
    : `${opponent.name}'s Waters — Waiting for ${opponent.name}'s move...`;
  document.getElementById('gameplay-error').classList.add('hidden');

  const sunkCells = new Set();
  (player.destroyedOpponentShips || []).forEach((s) => {
    s.cells.forEach((c) => sunkCells.add(c));
  });

  const container = document.getElementById('attack-grid');
  container.innerHTML = '';

  container.appendChild(document.createElement('div'));
  COLUMNS.forEach((col) => {
    const label = document.createElement('div');
    label.className = 'grid-label';
    label.textContent = col;
    container.appendChild(label);
  });

  for (let row = 0; row < GRID_SIZE; row += 1) {
    const rowLabel = document.createElement('div');
    rowLabel.className = 'grid-label';
    rowLabel.textContent = String(row + 1);
    container.appendChild(rowLabel);

    for (let col = 0; col < GRID_SIZE; col += 1) {
      const coord = formatCoord(col, row);
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'cell';
      cell.dataset.coord = coord;
      cell.setAttribute('aria-label', `Attack ${coord}`);

      const atk = player.attacks[coord];
      if (atk) {
        if (sunkCells.has(coord)) {
          cell.classList.add('cell-sunk');
          cell.textContent = '✕';
        } else if (atk.result === 'hit') {
          cell.classList.add('cell-hit');
          cell.textContent = '💥';
        } else {
          cell.classList.add('cell-miss');
          cell.textContent = '•';
        }
        cell.disabled = true;
      } else if ((gameMode === 'local' && turnLocked) || !isMyTurn) {
        cell.classList.add('cell-disabled');
        cell.disabled = true;
      } else {
        cell.addEventListener('click', () => handleAttack(coord));
      }

      container.appendChild(cell);
    }
  }
}

async function handleAttack(coord) {
  if (gameMode === 'local' && turnLocked) return;
  const errorEl = document.getElementById('gameplay-error');
  errorEl.classList.add('hidden');

  try {
    const endpoint = gameMode === 'online' ? `/api/lobby/${lobbyCode}/attack` : '/api/attack';
    const data = await api(endpoint, {
      method: 'POST',
      body: JSON.stringify({
        playerIndex: gameMode === 'online' ? myPlayerIndex : gameState.currentTurn,
        coord,
      }),
    });

    const prevTurn = gameState.currentTurn;
    gameState = data.state;

    const feedbackEl = document.getElementById('attack-feedback');
    const feedbackText = document.getElementById('attack-feedback-text');
    const nextBtn = document.getElementById('btn-next-turn');

    feedbackEl.classList.remove('hidden', 'is-hit', 'is-sunk', 'is-miss');

    if (data.outcome.shipDestroyed) {
      feedbackEl.classList.add('is-sunk');
      feedbackText.textContent = `HIT at ${coord}! ${data.outcome.destroyedShip.name} destroyed! (+${data.outcome.pointsEarned} pts)`;
    } else if (data.outcome.result === 'hit') {
      feedbackEl.classList.add('is-hit');
      feedbackText.textContent = `HIT at ${coord}! (+${data.outcome.pointsEarned} pts)`;
    } else {
      feedbackEl.classList.add('is-miss');
      feedbackText.textContent = `MISS at ${coord}. (0 pts)`;
    }

    if (gameMode === 'online') {
      nextBtn.classList.add('hidden');
      renderGameplay();
      if (gameState.phase === 'finished') {
        stopPolling();
        setTimeout(() => renderResults(), 900);
      }
      return;
    }

    // Local mode: lock board and require Pass Device click
    turnLocked = true;
    nextBtn.classList.remove('hidden');

    const savedTurn = gameState.currentTurn;
    gameState.currentTurn = prevTurn;
    renderGameplay();
    gameState.currentTurn = savedTurn;

    if (gameState.phase === 'finished') {
      nextBtn.textContent = 'View Final Results';
    } else {
      const nextPlayer = gameState.players[gameState.currentTurn];
      nextBtn.textContent = `Pass Device to ${nextPlayer.name}`;
    }
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.remove('hidden');
  }
}

function renderResults() {
  const { winner, players, config } = gameState;
  const titleEl = document.getElementById('results-winner-title');
  const reasonEl = document.getElementById('results-winner-reason');

  if (winner.isDraw) {
    titleEl.textContent = "It's a Draw!";
    reasonEl.textContent = `Both players finished all ${config.maxAttempts} attempts with equal scores.`;
  } else {
    const winPlayer = players[winner.playerIndex];
    titleEl.textContent = `${winPlayer.name} Wins!`;
    reasonEl.textContent =
      winner.reason === 'complete_destruction'
        ? `${winPlayer.name} destroyed all 5 opponent ships within ${winPlayer.attemptsUsed} attempts!`
        : `${winPlayer.name} won on total points after both players used all ${config.maxAttempts} attempts.`;
  }

  const cardsEl = document.getElementById('results-cards');
  cardsEl.innerHTML = '';

  players.forEach((p, idx) => {
    const isWinner = !winner.isDraw && winner.playerIndex === idx;
    const card = document.createElement('div');
    card.className = `result-card${isWinner ? ' is-winner' : ''}`;
    card.innerHTML = `
      <h3>
        <span>${p.name}</span>
        ${isWinner ? '<span class="winner-badge">Winner</span>' : ''}
      </h3>
      <div class="result-stats">
        <div class="result-row"><span>Final Score</span><strong>${p.score}</strong></div>
        <div class="result-row"><span>Successful Hits</span><strong>${p.hits}</strong></div>
        <div class="result-row"><span>Ships Destroyed</span><strong>${p.destroyedShips} / 5</strong></div>
        <div class="result-row"><span>Attempts Used</span><strong>${p.attemptsUsed} / ${config.maxAttempts}</strong></div>
      </div>
    `;
    cardsEl.appendChild(card);
  });

  document.getElementById('btn-play-again').textContent =
    gameMode === 'online' ? 'Rematch (Same Lobby)' : 'Play Again';
  showScreen('results');
}

async function resetToMenu() {
  stopPolling();
  lobbyCode = null;
  playerToken = null;
  myPlayerIndex = 0;
  gameMode = 'local';
  turnLocked = false;
  document.getElementById('attack-feedback').classList.add('hidden');
  gameState = await api('/api/reset', { method: 'POST' });
  showScreen('menu');
}

// Menu & Navigation Events
document.getElementById('btn-start-local').addEventListener('click', () => {
  stopPolling();
  gameMode = 'local';
  lobbyCode = null;
  playerToken = null;
  showScreen('names');
});

document.getElementById('btn-start-online').addEventListener('click', () => {
  stopPolling();
  gameMode = 'online';
  document.getElementById('online-menu-error').classList.add('hidden');
  showScreen('onlineMenu');
});

document.getElementById('btn-online-back').addEventListener('click', () => {
  showScreen('menu');
});

document.getElementById('btn-names-back').addEventListener('click', () => {
  showScreen('menu');
});

// Online Lobby Create / Join
document.getElementById('btn-create-lobby').addEventListener('click', async () => {
  const errorEl = document.getElementById('online-menu-error');
  errorEl.classList.add('hidden');
  const playerName = document.getElementById('input-online-name').value;

  try {
    const data = await api('/api/lobby/create', {
      method: 'POST',
      body: JSON.stringify({ playerName }),
    });
    gameMode = 'online';
    lobbyCode = data.code;
    playerToken = data.token;
    myPlayerIndex = data.playerIndex;
    gameState = data.state;

    document.getElementById('wait-lobby-code').textContent = lobbyCode;
    document.getElementById('wait-lobby-status').textContent = 'Waiting for your friend to join...';
    showScreen('lobbyWait');
    startPolling();
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.remove('hidden');
  }
});

document.getElementById('form-join-lobby').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorEl = document.getElementById('online-menu-error');
  errorEl.classList.add('hidden');

  const code = document.getElementById('input-lobby-code').value.trim().toUpperCase();
  const playerName = document.getElementById('input-online-name').value;

  try {
    const data = await api('/api/lobby/join', {
      method: 'POST',
      body: JSON.stringify({ code, playerName }),
    });
    gameMode = 'online';
    lobbyCode = data.code;
    playerToken = data.token;
    myPlayerIndex = data.playerIndex;
    gameState = data.state;

    initPlacementScreen(myPlayerIndex);
    startPolling();
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.remove('hidden');
  }
});

document.getElementById('btn-copy-code').addEventListener('click', async () => {
  if (!lobbyCode) return;
  try {
    await navigator.clipboard.writeText(lobbyCode);
    const btn = document.getElementById('btn-copy-code');
    btn.textContent = 'Copied!';
    setTimeout(() => {
      btn.textContent = 'Copy Code';
    }, 1500);
  } catch {
    // Fallback ignored if clipboard blocked
  }
});

document.getElementById('btn-cancel-lobby').addEventListener('click', resetToMenu);

// Local Player Names Submit
document.getElementById('form-names').addEventListener('submit', async (e) => {
  e.preventDefault();
  const p1 = document.getElementById('input-p1-name').value;
  const p2 = document.getElementById('input-p2-name').value;
  gameState = await api('/api/setup/players', {
    method: 'POST',
    body: JSON.stringify({ player1Name: p1, player2Name: p2 }),
  });
  initPlacementScreen(gameState.setupTurn);
});

// Placement Controls
function toggleOrientation() {
  orientation = orientation === 'H' ? 'V' : 'H';
  document.getElementById('btn-orientation').textContent =
    `Orientation: ${orientation === 'H' ? 'Horizontal (H)' : 'Vertical (V)'}`;
}

document.getElementById('btn-orientation').addEventListener('click', toggleOrientation);

document.addEventListener('keydown', (e) => {
  if ((e.key === 'r' || e.key === 'R') && !screens.placement.classList.contains('hidden')) {
    toggleOrientation();
  }
});

document.getElementById('btn-randomize').addEventListener('click', async () => {
  const { placements } = await api('/api/setup/random');
  draftPlacements = new Map();
  placements.forEach((p) => {
    draftPlacements.set(p.id, {
      id: p.id,
      startCoord: p.startCoord,
      orientation: p.orientation,
      cells: p.cells,
    });
  });
  document.getElementById('placement-error').classList.add('hidden');
  renderShipList();
  renderPlacementGrid();
});

document.getElementById('btn-clear-ships').addEventListener('click', () => {
  draftPlacements.clear();
  selectedShipId = 1;
  document.getElementById('placement-error').classList.add('hidden');
  renderShipList();
  renderPlacementGrid();
});

document.getElementById('btn-confirm-fleet').addEventListener('click', async () => {
  const errorEl = document.getElementById('placement-error');
  errorEl.classList.add('hidden');
  try {
    const ships = Array.from(draftPlacements.values()).map(({ id, startCoord, orientation: ori }) => ({
      id,
      startCoord,
      orientation: ori,
    }));

    if (gameMode === 'online') {
      const data = await api(`/api/lobby/${lobbyCode}/place`, {
        method: 'POST',
        body: JSON.stringify({ ships }),
      });
      gameState = data.state;

      if (gameState.phase === 'playing') {
        document.getElementById('attack-feedback').classList.add('hidden');
        turnLocked = false;
        renderGameplay();
        showScreen('gameplay');
      } else {
        const opp = gameState.players[1 - myPlayerIndex];
        document.getElementById('online-wait-subtitle').textContent =
          `Your ships are deployed. Waiting for ${opp.name} to finish placing their fleet...`;
        showScreen('onlineWait');
      }
      return;
    }

    const currentSetupPlayer = gameState.setupTurn;
    gameState = await api('/api/setup/place', {
      method: 'POST',
      body: JSON.stringify({ playerIndex: currentSetupPlayer, ships }),
    });

    if (gameState.phase === 'setup') {
      const nextPlayer = gameState.players[gameState.setupTurn];
      showPassScreen(
        `Pass the device to ${nextPlayer.name}`,
        `${nextPlayer.name}, it's your turn to secretly place your 5 ships.`,
        () => initPlacementScreen(gameState.setupTurn)
      );
    } else if (gameState.phase === 'playing') {
      const firstPlayer = gameState.players[gameState.currentTurn];
      showPassScreen(
        `Pass the device to ${firstPlayer.name}`,
        'All ships are deployed! Battle is about to begin.',
        () => {
          turnLocked = false;
          document.getElementById('attack-feedback').classList.add('hidden');
          renderGameplay();
          showScreen('gameplay');
        }
      );
    }
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.remove('hidden');
  }
});

document.getElementById('btn-pass-ready').addEventListener('click', () => {
  if (typeof passCallback === 'function') {
    const cb = passCallback;
    passCallback = null;
    cb();
  }
});

document.getElementById('btn-next-turn').addEventListener('click', () => {
  document.getElementById('attack-feedback').classList.add('hidden');
  if (gameState.phase === 'finished') {
    renderResults();
    return;
  }
  const nextPlayer = gameState.players[gameState.currentTurn];
  showPassScreen(
    `Pass the device to ${nextPlayer.name}`,
    `It's ${nextPlayer.name}'s turn to attack.`,
    () => {
      turnLocked = false;
      renderGameplay();
      showScreen('gameplay');
    }
  );
});

document.getElementById('btn-play-again').addEventListener('click', async () => {
  if (gameMode === 'online') {
    const data = await api(`/api/lobby/${lobbyCode}/reset`, { method: 'POST' });
    gameState = data.state;
    initPlacementScreen(myPlayerIndex);
    startPolling();
    return;
  }
  await resetToMenu();
  showScreen('names');
});

document.getElementById('btn-results-menu').addEventListener('click', resetToMenu);
document.getElementById('btn-menu-reset').addEventListener('click', resetToMenu);
btnTopReset.addEventListener('click', resetToMenu);

// Instructions Modal
function openInstructions() {
  modalInstructions.classList.remove('hidden');
}
function closeInstructions() {
  modalInstructions.classList.add('hidden');
}

document.getElementById('btn-menu-instructions').addEventListener('click', openInstructions);
document.getElementById('btn-top-instructions').addEventListener('click', openInstructions);
document.getElementById('btn-close-instructions').addEventListener('click', closeInstructions);
modalInstructions.querySelector('.modal-backdrop').addEventListener('click', closeInstructions);

// Initialize on load
(async function init() {
  await resetToMenu();
})();
