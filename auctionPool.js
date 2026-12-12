// auctionPool.js
// Deterministic, per-room player pool.
//
// The /players route and the AI both use this module, so that:
//   * every client in a room sees the same ratings (they used to be re-rolled on every request)
//   * the server can reproduce the exact order in which players will come under the hammer
//     (same selection + ordering logic as public/js/auction2.js), which lets the AI "know
//     who is still to come".

const fs = require("fs");
const path = require("path");

const CATEGORY_ORDER = [
  "BAT", "BAT WK", "ALL", "FBOWL", "SPIN", "UC-BAT", "UC-ALL", "UC-BOWL", "UC-SPIN",
];

const CATEGORY_SETS = {
  BAT: ["L1S1", "L1S2", "L1S3", "L1S4", "L1S5", "L1S6"],
  FBOWL: ["L2S1", "L2S2", "L2S3", "L2S4"],
  SPIN: ["L3S1", "L3S2"],
  ALL: ["L4S1", "L4S2", "L4S3"],
  "BAT WK": ["L5S1", "L5S2"],
  "UC-BAT": ["L6S1"],
  "UC-ALL": ["L7S1"],
  "UC-BOWL": ["L8S1"],
  "UC-SPIN": ["L9S1"],
};

const MANDATORY_PER_TEAM = { BAT: 3, "BAT WK": 1, ALL: 1, FBOWL: 2, SPIN: 2 };

// ---------- raw data ----------
let rawCache = null;
let rawMtime = 0;
function loadRawPlayers() {
  const file = path.join(__dirname, "data", "players.json");
  const mtime = fs.statSync(file).mtimeMs;
  if (!rawCache || mtime !== rawMtime) {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    rawCache = parsed.players || parsed;
    rawMtime = mtime;
  }
  return rawCache;
}

// ---------- seeded randomness ----------
function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Rating modes (chosen by the room creator in the lobby):
//   "default" - the rating written in data/players.json, unchanged
//   "random"  - that rating moved by -1, 0 or +1 (whole numbers), kept between 5 and 10
// Both are deterministic for a given (room, player), so every client and the AI see the same value.
const RATING_MIN = 5;
const RATING_MAX = 10;

function normaliseMode(mode) {
  return mode === "random" ? "random" : "default";
}

function ratingFor(roomCode, player, mode) {
  const base = parseFloat(player.rating);
  const safeBase = Number.isFinite(base) ? base : 7;
  if (normaliseMode(mode) === "default") return safeBase.toFixed(1);

  const rnd = mulberry32(hashString(`${roomCode}|${player.name}`))();
  const variation = Math.floor(rnd * 3) - 1; // -1, 0 or +1
  const rating = Math.max(RATING_MIN, Math.min(RATING_MAX, Math.round(safeBase) + variation));
  return rating.toFixed(1);
}

// ---------- what GET /players?room=XXXX returns ----------
function buildRoomPlayers(roomCode, ratingMode) {
  const players = loadRawPlayers();
  const seed = roomCode.split("").reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const shuffled = [...players];

  // same deterministic shuffle the route always used
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = (seed + i) % (i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  return shuffled.map((p) => ({
    ...p,
    rating: ratingFor(roomCode, p, ratingMode),
    basePrice: parseFloat(p.basePrice) || 0.5,
  }));
}

// ---------- port of the client's selection / ordering logic ----------
function extractSequenceNumber(category) {
  if (!category) return 999;
  const match = category.match(/L\d+S(\d+)/);
  return match ? parseInt(match[1]) : 999;
}

function sortByCategoryAndSequence(players) {
  return players.sort((a, b) => {
    const ca = a.category || "";
    const cb = b.category || "";
    if (ca < cb) return -1;
    if (ca > cb) return 1;
    return (a.sequence || 999) - (b.sequence || 999);
  });
}

function calculateRequired(teamCount) {
  const required = {};
  Object.keys(MANDATORY_PER_TEAM).forEach((role) => {
    const mandatory = MANDATORY_PER_TEAM[role] * teamCount;
    const buffer = role === "BAT WK" || role === "ALL" ? 2.0 : 1.5;
    required[role] = Math.ceil(mandatory * buffer);
  });
  return required;
}

function selectPlayersForAuction(allPlayers, teamCount) {
  const required = calculateRequired(teamCount);
  const selected = [];
  const selectedIds = new Set();

  Object.keys(required).forEach((role) => {
    const countNeeded = required[role];
    const sets = CATEGORY_SETS[role];
    if (!sets || countNeeded <= 0) return;

    const availableForRole = allPlayers.filter(
      (p) => p.role === role && !selectedIds.has(p.id)
    );
    const inSets = [];
    for (const set of sets) {
      inSets.push(...availableForRole.filter((p) => p.role === role && p.category === set));
    }
    const sorted = [...inSets].sort((a, b) => (a.sequence || 999) - (b.sequence || 999));
    sorted.slice(0, Math.min(countNeeded, sorted.length)).forEach((p) => {
      selected.push(p);
      selectedIds.add(p.id);
    });
  });

  return selected;
}

// Full ordered list of players that will be auctioned in a room with `teamCount` teams
function buildAuctionQueue(roomCode, teamCount, ratingMode) {
  let players = buildRoomPlayers(roomCode, ratingMode).map((p, index) => ({
    ...p,
    id: `player-${index}`,
    sequence: extractSequenceNumber(p.category),
  }));
  players = sortByCategoryAndSequence(players);

  const selected = selectPlayersForAuction(players, teamCount);

  const queue = [];
  for (const cat of CATEGORY_ORDER) {
    queue.push(
      ...selected
        .filter((p) => p.role === cat)
        .sort((a, b) => (a.sequence || 999) - (b.sequence || 999))
    );
  }
  return queue.map((p) => ({ ...p, rating: parseFloat(p.rating) }));
}

// photo path for a player (used by the results screen)
let imageIndex = null;
function getPlayerImage(name) {
  if (!imageIndex) {
    imageIndex = {};
    loadRawPlayers().forEach((p) => {
      imageIndex[p.name] = p.image ? "/" + String(p.image).replace(/^\//, "") : null;
    });
  }
  return imageIndex[name] || null;
}

module.exports = {
  getPlayerImage,
  buildRoomPlayers,
  buildAuctionQueue,
  CATEGORY_ORDER,
  CATEGORY_SETS,
  RATING_MIN,
  RATING_MAX,
  _internals: { ratingFor, normaliseMode, hashString, mulberry32, selectPlayersForAuction, extractSequenceNumber, sortByCategoryAndSequence },
};
