const MAX_ATTEMPTS = 20;
const GRID_SIZE = 9;
const COLUMNS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'];
const SHIP_SPECS = [
  { id: 1, name: 'Ship 1', size: 5 },
  { id: 2, name: 'Ship 2', size: 4 },
  { id: 3, name: 'Ship 3', size: 3 },
  { id: 4, name: 'Ship 4', size: 2 },
  { id: 5, name: 'Ship 5', size: 2 },
];

const HIT_POINTS = 0.5;
const DESTROY_BONUS = 2;

function createPlayer(defaultName) {
  return {
    name: defaultName,
    ships: [],
    attacks: {},
    score: 0,
    hits: 0,
    destroyedShips: 0,
    attemptsUsed: 0,
    ready: false,
  };
}

function createInitialState() {
  return {
    phase: 'menu', // 'menu' | 'setup' | 'playing' | 'finished'
    setupTurn: 0,
    currentTurn: 0,
    winner: null,
    players: [createPlayer('Player 1'), createPlayer('Player 2')],
  };
}

function parseCoord(coord) {
  if (typeof coord !== 'string') return null;
  const normalized = coord.trim().toUpperCase();
  if (!/^[A-I][1-9]$/.test(normalized)) return null;
  const col = COLUMNS.indexOf(normalized[0]);
  const row = Number(normalized[1]) - 1;
  return { col, row, coord: normalized };
}

function formatCoord(col, row) {
  if (col < 0 || col >= GRID_SIZE || row < 0 || row >= GRID_SIZE) return null;
  return `${COLUMNS[col]}${row + 1}`;
}

function computeShipCells(startCoord, orientation, size) {
  const parsed = parseCoord(startCoord);
  if (!parsed) return { error: `Invalid coordinate: ${startCoord}` };
  if (orientation !== 'H' && orientation !== 'V') {
    return { error: `Invalid orientation: ${orientation}. Use 'H' or 'V'.` };
  }

  const cells = [];
  for (let i = 0; i < size; i += 1) {
    const col = orientation === 'H' ? parsed.col + i : parsed.col;
    const row = orientation === 'V' ? parsed.row + i : parsed.row;
    const coord = formatCoord(col, row);
    if (!coord) {
      return { error: `Ship placement starting at ${parsed.coord} (${orientation}) goes out of bounds.` };
    }
    cells.push(coord);
  }
  return { cells };
}

function validateAndBuildFleet(placements) {
  if (!Array.isArray(placements) || placements.length !== SHIP_SPECS.length) {
    return { error: `Expected ${SHIP_SPECS.length} ship placements.` };
  }

  const specById = new Map(SHIP_SPECS.map((s) => [s.id, s]));
  const seenIds = new Set();
  const occupied = new Set();
  const builtShips = [];

  for (const item of placements) {
    const spec = specById.get(Number(item?.id));
    if (!spec) {
      return { error: `Unknown ship id: ${item?.id}` };
    }
    if (seenIds.has(spec.id)) {
      return { error: `Duplicate placement for ${spec.name}.` };
    }
    seenIds.add(spec.id);

    const { cells, error } = computeShipCells(item.startCoord, item.orientation, spec.size);
    if (error) return { error: `${spec.name}: ${error}` };

    for (const cell of cells) {
      if (occupied.has(cell)) {
        return { error: `${spec.name} overlaps another ship at ${cell}.` };
      }
      occupied.add(cell);
    }

    builtShips.push({
      id: spec.id,
      name: spec.name,
      size: spec.size,
      orientation: item.orientation,
      cells,
      hits: [],
      destroyed: false,
    });
  }

  builtShips.sort((a, b) => a.id - b.id);
  return { ships: builtShips };
}

function generateRandomFleet() {
  const occupied = new Set();
  const placements = [];

  for (const spec of SHIP_SPECS) {
    let placed = false;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const orientation = Math.random() < 0.5 ? 'H' : 'V';
      const maxCol = orientation === 'H' ? GRID_SIZE - spec.size : GRID_SIZE - 1;
      const maxRow = orientation === 'V' ? GRID_SIZE - spec.size : GRID_SIZE - 1;
      const col = Math.floor(Math.random() * (maxCol + 1));
      const row = Math.floor(Math.random() * (maxRow + 1));
      const startCoord = formatCoord(col, row);
      const { cells } = computeShipCells(startCoord, orientation, spec.size);

      if (cells && cells.every((c) => !occupied.has(c))) {
        cells.forEach((c) => occupied.add(c));
        placements.push({ id: spec.id, name: spec.name, size: spec.size, startCoord, orientation, cells });
        placed = true;
        break;
      }
    }
    if (!placed) {
      return generateRandomFleet();
    }
  }

  return placements;
}

function startPlayersSetup(state, player1Name, player2Name) {
  const next = createInitialState();
  next.phase = 'setup';
  next.setupTurn = 0;
  next.players[0].name = (typeof player1Name === 'string' && player1Name.trim()) || 'Player 1';
  next.players[1].name = (typeof player2Name === 'string' && player2Name.trim()) || 'Player 2';
  return { state: next };
}

function placePlayerFleet(state, playerIndex, placements, options = {}) {
  const { simultaneous = false } = options;
  if (state.phase !== 'setup') {
    return { error: 'Game is not in setup phase.' };
  }
  if (playerIndex !== 0 && playerIndex !== 1) {
    return { error: 'Invalid player index.' };
  }
  if (!simultaneous && playerIndex !== state.setupTurn) {
    return { error: `It is currently ${state.players[state.setupTurn].name}'s turn to place ships.` };
  }
  if (simultaneous && state.players[playerIndex].ready) {
    return { error: 'Your fleet is already locked in.' };
  }

  const { ships, error } = validateAndBuildFleet(placements);
  if (error) return { error };

  const player = state.players[playerIndex];
  player.ships = ships;
  player.ready = true;

  if (simultaneous) {
    if (state.players[0].ready && state.players[1].ready) {
      state.phase = 'playing';
      state.currentTurn = 0;
    }
  } else if (playerIndex === 0) {
    state.setupTurn = 1;
  } else {
    state.phase = 'playing';
    state.currentTurn = 0;
  }

  return { state };
}

function processAttack(state, playerIndex, rawCoord) {
  if (state.phase !== 'playing') {
    return { error: 'Game is not currently active.' };
  }
  if (playerIndex !== state.currentTurn) {
    return { error: `It is ${state.players[state.currentTurn].name}'s turn.` };
  }

  const parsed = parseCoord(rawCoord);
  if (!parsed) {
    return { error: `Invalid coordinate: ${rawCoord}` };
  }

  const attacker = state.players[playerIndex];
  const defender = state.players[1 - playerIndex];

  if (attacker.attemptsUsed >= MAX_ATTEMPTS) {
    return { error: `${attacker.name} has already used all ${MAX_ATTEMPTS} attempts.` };
  }

  if (attacker.attacks[parsed.coord]) {
    return { error: `Coordinate ${parsed.coord} was already targeted. Choose another cell.` };
  }

  attacker.attemptsUsed += 1;

  const hitShip = defender.ships.find((ship) => ship.cells.includes(parsed.coord));
  let outcome;

  if (!hitShip) {
    attacker.attacks[parsed.coord] = { result: 'miss' };
    outcome = {
      coord: parsed.coord,
      result: 'miss',
      pointsEarned: 0,
      shipDestroyed: false,
      destroyedShip: null,
    };
  } else {
    hitShip.hits.push(parsed.coord);
    attacker.hits += 1;
    let pointsEarned = HIT_POINTS;

    let justDestroyed = false;
    if (!hitShip.destroyed && hitShip.hits.length === hitShip.size) {
      hitShip.destroyed = true;
      justDestroyed = true;
      attacker.destroyedShips += 1;
      pointsEarned += DESTROY_BONUS;
    }

    attacker.score = Number((attacker.score + pointsEarned).toFixed(2));
    attacker.attacks[parsed.coord] = {
      result: 'hit',
      shipId: hitShip.id,
      shipDestroyed: hitShip.destroyed,
    };

    outcome = {
      coord: parsed.coord,
      result: 'hit',
      pointsEarned,
      shipDestroyed: justDestroyed,
      destroyedShip: justDestroyed
        ? { id: hitShip.id, name: hitShip.name, cells: [...hitShip.cells] }
        : null,
    };
  }

  // Check Condition 1: All 5 opponent ships destroyed
  if (attacker.destroyedShips === SHIP_SPECS.length) {
    state.phase = 'finished';
    state.winner = {
      isDraw: false,
      playerIndex,
      reason: 'complete_destruction',
    };
    return { state, outcome };
  }

  // Check Condition 2: Both players used all 20 attempts
  const bothExhausted = state.players.every((p) => p.attemptsUsed >= MAX_ATTEMPTS);
  if (bothExhausted) {
    state.phase = 'finished';
    const [p1, p2] = state.players;
    if (p1.score === p2.score) {
      state.winner = {
        isDraw: true,
        playerIndex: null,
        reason: 'highest_score_draw',
      };
    } else {
      state.winner = {
        isDraw: false,
        playerIndex: p1.score > p2.score ? 0 : 1,
        reason: 'highest_score',
      };
    }
    return { state, outcome };
  }

  // Advance turn to the other player if they still have attempts left
  const otherIndex = 1 - playerIndex;
  if (state.players[otherIndex].attemptsUsed < MAX_ATTEMPTS) {
    state.currentTurn = otherIndex;
  }

  return { state, outcome };
}

function getSanitizedState(state) {
  return {
    phase: state.phase,
    setupTurn: state.setupTurn,
    currentTurn: state.currentTurn,
    winner: state.winner,
    config: {
      gridSize: GRID_SIZE,
      maxAttempts: MAX_ATTEMPTS,
      columns: COLUMNS,
      ships: SHIP_SPECS,
    },
    players: state.players.map((player, idx) => {
      const opponent = state.players[1 - idx];
      const destroyedOpponentShips = opponent.ships
        .filter((s) => s.destroyed)
        .map((s) => ({ id: s.id, name: s.name, size: s.size, cells: [...s.cells] }));

      return {
        name: player.name,
        score: player.score,
        hits: player.hits,
        destroyedShips: player.destroyedShips,
        attemptsUsed: player.attemptsUsed,
        attemptsRemaining: MAX_ATTEMPTS - player.attemptsUsed,
        ready: player.ready,
        attacks: player.attacks,
        destroyedOpponentShips,
        ...(state.phase === 'finished'
          ? { ships: player.ships.map((s) => ({ id: s.id, name: s.name, cells: s.cells, destroyed: s.destroyed })) }
          : {}),
      };
    }),
  };
}

module.exports = {
  MAX_ATTEMPTS,
  GRID_SIZE,
  COLUMNS,
  SHIP_SPECS,
  createInitialState,
  generateRandomFleet,
  startPlayersSetup,
  placePlayerFleet,
  processAttack,
  getSanitizedState,
};
