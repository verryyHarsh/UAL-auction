// resultsBuilder.js
// Builds the final auction summary on the server, so every client (including people who
// refresh or join late) sees exactly the same standings, awards and stats.

const { getPlayerImage } = require("./auctionPool");

const GROUP_OF = { BAT: "BAT", "BAT WK": "WK", ALL: "ALL", FBOWL: "BOWL", SPIN: "BOWL" };
const MANDATORY = { BAT: 3, WK: 1, ALL: 1, BOWL: 4 };
const ROLE_ORDER = { BAT: 0, "BAT WK": 1, ALL: 2, FBOWL: 3, SPIN: 4 };
const SQUAD_SIZE = 11;

const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;

function buildTeam(room, owner, code) {
  const raw = ((room.teamData || {})[code] || {}).players || [];
  const players = raw
    .map((p) => ({
      id: p.playerId,
      name: p.playerName,
      role: p.role,
      rating: parseFloat(p.rating) || 0,
      price: parseFloat(p.price) || 0,
      basePrice: parseFloat(p.basePrice) || 0,
      image: getPlayerImage(p.playerName),
    }))
    .sort((a, b) => (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9) || b.rating - a.rating);

  const composition = { BAT: 0, WK: 0, ALL: 0, BOWL: 0 };
  let spent = 0;
  let totalRating = 0;
  for (const p of players) {
    const g = GROUP_OF[p.role];
    if (g) composition[g]++;
    spent += p.price;
    totalRating += p.rating;
  }
  const elim = (room.eliminated || {})[code] || null;
  const complete = players.length >= SQUAD_SIZE;
  const valid = complete && Object.keys(MANDATORY).every((g) => composition[g] >= MANDATORY[g]);

  return {
    team: code,
    owner,
    isAI: owner.startsWith("AI-"),
    players,
    count: players.length,
    totalRating: r1(totalRating),
    spent: r2(spent),
    purseLeft: r2(room.budget - spent),
    avgPrice: players.length ? r2(spent / players.length) : 0,
    avgRating: players.length ? r1(totalRating / players.length) : 0,
    ratingPerCr: spent > 0 ? r2(totalRating / spent) : 0,
    composition,
    complete,
    valid,
    eliminated: elim ? { group: elim.group, label: elim.label, need: elim.need, had: elim.had, reason: elim.reason } : null,
  };
}

function buildResults(room) {
  const teams = Object.entries(room.teamAssignments || {}).map(([owner, code]) => buildTeam(room, owner, code));

  // teams still in the race rank above eliminated ones; inside each group the winner is the
  // highest total rating (same rule the game always used) and purse left breaks ties
  teams.sort(
    (a, b) =>
      (a.eliminated ? 1 : 0) - (b.eliminated ? 1 : 0) ||
      b.totalRating - a.totalRating ||
      b.purseLeft - a.purseLeft ||
      a.spent - b.spent
  );
  teams.forEach((t, i) => (t.rank = i + 1));

  const sales = [];
  for (const t of teams) {
    for (const p of t.players) sales.push({ ...p, team: t.team, owner: t.owner, isAI: t.isAI });
  }

  const pick = (arr, scoreFn) =>
    arr.reduce((best, x) => (best === null || scoreFn(x) > scoreFn(best) ? x : best), null);

  const awards = {};
  if (sales.length) {
    awards.mostExpensive = pick(sales, (p) => p.price);
    awards.topRated = pick(sales, (p) => p.rating * 1000 - p.price); // cheaper wins a tie
    const avgRating = sales.reduce((s, p) => s + p.rating, 0) / sales.length;
    const good = sales.filter((p) => p.rating >= avgRating && p.price > 0);
    if (good.length) awards.bestValue = pick(good, (p) => p.rating / p.price);
    const war = sales.filter((p) => p.basePrice > 0 && p.price > p.basePrice);
    if (war.length) {
      const w = pick(war, (p) => p.price / p.basePrice);
      awards.biggestWar = { ...w, multiple: r1(w.price / w.basePrice) };
    }
    const spenders = teams.filter((t) => t.spent > 0 && t.count >= 3);
    if (spenders.length) {
      const t = pick(spenders, (x) => x.ratingPerCr);
      awards.smartestSpender = { team: t.team, owner: t.owner, isAI: t.isAI, ratingPerCr: t.ratingPerCr, totalRating: t.totalRating, spent: t.spent };
    }
  }

  const totalSpent = r2(sales.reduce((s, p) => s + p.price, 0));
  const topBuys = [...sales].sort((a, b) => b.price - a.price || b.rating - a.rating).slice(0, 10);

  return {
    roomCode: room.code,
    budget: room.budget,
    ratingMode: room.ratingMode || "default",
    hostName: room.hostOnly ? room.admin : null,
    endedAt: new Date().toISOString(),
    teams,
    awards,
    topBuys,
    stats: {
      teamCount: teams.length,
      humanTeams: teams.filter((t) => !t.isAI).length,
      aiTeams: teams.filter((t) => t.isAI).length,
      totalSold: sales.length,
      totalSpent,
      avgPrice: sales.length ? r2(totalSpent / sales.length) : 0,
      avgRating: sales.length ? r1(sales.reduce((s, p) => s + p.rating, 0) / sales.length) : 0,
      completeTeams: teams.filter((t) => t.complete).length,
      eliminatedTeams: teams.filter((t) => t.eliminated).length,
    },
  };
}

module.exports = { buildResults };
