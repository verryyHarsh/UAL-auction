// Headless simulation of whole auctions driven by the REAL AuctionEngine + AI (virtual time).
// Usage: node test/engine_sim.js [runs] [default|random]
const { AuctionEngine, RULES, GROUP_OF } = require("../auctionEngine");
const { AuctionPlannerAIManager, _internals: I } = require("../aiplayer");
const { buildAuctionQueue } = require("../auctionPool");

class VClock {
  constructor() { this.t = 0; this.q = []; this.n = 0; }
  now() { return this.t; }
  setTimeout(fn, ms) { const id = ++this.n; this.q.push({ id, at: this.t + Math.max(0, ms), fn }); return id; }
  clearTimeout(id) { this.q = this.q.filter((e) => e.id !== id); }
  step() { if (!this.q.length) return false; this.q.sort((a, b) => a.at - b.at || a.id - b.id); const e = this.q.shift(); this.t = e.at; e.fn(); return true; }
}
function mulberry(a) { return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const TEAMS = ["CSK", "MI", "RCB", "KKR", "DC", "SRH", "RR", "PK", "GT", "LSG"];

// naive human-like bidders (they follow the client rules but do NOT plan for elimination)
function makeProxy(kind, rng, stats) {
  const k = { greedy: [0.9, 1.5, 1.5, 0], careful: [0.8, 1.05, 1.0, 0.6], erratic: [0.6, 2.0, 1.2, 0], lazy: [0.2, 0.5, 1, 0] }[kind];
  return (ctx) => {
    const { me, player: p, currentBid: cur, leader, owner } = ctx;
    if (me.roster.slotsLeft <= 0 || leader === owner || !I.canBid(me.roster, p.role)) return null;
    const next = I.nextBidAmount(cur, p.basePrice);
    const z = (p.rating - stats.mean) / stats.sd;
    let max = (me.budgetLeft / me.roster.slotsLeft) * Math.exp(0.5 * z) * (k[0] + rng() * (k[1] - k[0]));
    if (z >= 1) max *= k[2];
    max = Math.min(max, me.budgetLeft - k[3] * (me.roster.slotsLeft - 1));
    if (next > max || next > me.budgetLeft) return null;
    return { amount: next, delay: rng() < 0.3 ? 6500 + rng() * 1800 : 600 + rng() * 3200 };
  };
}

function runAuction({ seed, nAI, proxies, ratingMode = "default" }) {
  const rng = mulberry(seed), clock = new VClock();
  const code = "E" + seed.toString(36).toUpperCase().padStart(5, "0");
  const room = { code, ratingMode, budget: 100, teamAssignments: {}, teamData: {}, playerTeams: {}, aiManager: null };
  const owners = proxies.map((k, i) => ({ owner: `Human${i + 1}`, kind: k }));
  owners.forEach((o, i) => (room.teamAssignments[o.owner] = TEAMS[i]));
  const rm = { rooms: { [code]: room } };
  const mgr = new AuctionPlannerAIManager({ clock, rng, verbose: false });
  if (nAI) { mgr.init(code, proxies.length, nAI, 100, rm); Object.values(mgr.aiPlayers).forEach((a) => (room.teamAssignments[a.owner] = a.teamName)); }
  mgr.roomManager = rm; mgr.roomCode = code; room.aiManager = mgr;

  const events = [];
  let version = 0, pending = [];
  const bots = Object.fromEntries(owners.map((o) => [o.owner, null]));
  let engine, stats;
  const planProxies = () => {
    pending.forEach((id) => clock.clearTimeout(id)); pending = [];
    if (!room.currentPlayer) return;
    const v = version;
    owners.forEach((o) => {
      const code2 = room.teamAssignments[o.owner];
      const players = (room.teamData[code2] || {}).players || [];
      const roster = I.analyseRoster(players);
      const me = { roster, budgetLeft: room.budget - roster.spent };
      if (room.eliminated[code2]) return;
      const plan = bots[o.owner]({ me, owner: o.owner, leader: room.highestBidder, currentBid: room.currentBid, player: { ...room.currentPlayer, rating: parseFloat(room.currentPlayer.rating) } });
      if (plan) pending.push(clock.setTimeout(() => { if (v === version) engine.placeBid(o.owner, plan.amount); }, plan.delay));
    });
  };
  const io = { to: () => ({ emit: (e, p) => {
    events.push([e, p, clock.now()]);
    if (e === "playerSelected" || e === "bidUpdate") { version++; planProxies(); }
    if (e === "playerSold" || e === "playerUnsold") { version++; pending.forEach((id) => clock.clearTimeout(id)); pending = []; }
  } }) };
  engine = new AuctionEngine({ io, roomCode: code, room, clock });
  room.engine = engine;
  mgr.attach({ placeBid: (rc, u, a) => engine.placeBid(u, a).ok });
  stats = I.ratingStats(buildAuctionQueue(code, Object.keys(room.teamAssignments).length, ratingMode));
  owners.forEach((o) => (bots[o.owner] = makeProxy(o.kind, rng, stats)));

  engine.start();
  let guard = 0;
  while (!engine.finished && clock.step() && guard++ < 400000);
  return { room, engine, events, minutes: clock.now() / 60000, owners, mgr };
}

// every surviving team must satisfy EVERY category minimum; every eliminated team must really have been short
function checkInvariants(room) {
  const problems = [];
  const mins = { BAT: 3, WK: 1, ALL: 1, BOWL: 4 };
  for (const [owner, code] of Object.entries(room.teamAssignments)) {
    const players = (room.teamData[code] || {}).players || [];
    const cnt = { BAT: 0, WK: 0, ALL: 0, BOWL: 0 };
    players.forEach((p) => cnt[GROUP_OF[p.role]]++);
    const el = room.eliminated[code];
    if (el) { if (cnt[el.group] >= mins[el.group]) problems.push(`${code} eliminated in ${el.group} but had ${cnt[el.group]}`); }
    else for (const g of Object.keys(mins)) if (cnt[g] < mins[g]) problems.push(`${code} survived with only ${cnt[g]} ${g}`);
    if (players.length > 11) problems.push(`${code} has ${players.length} players`);
  }
  return problems;
}

module.exports = { runAuction, checkInvariants, VClock };

if (require.main === module) {
  const runs = parseInt(process.argv[2] || "30"), ratingMode = process.argv[3] || "default";
  const sc = [
    { name: "duel 1 AI vs greedy", nAI: 1, p: ["greedy"] },
    { name: "4 teams: 1 AI + 3 humans", nAI: 1, p: ["greedy", "careful", "erratic"] },
    { name: "8 teams: 1 AI + 7 humans", nAI: 1, p: ["greedy", "careful", "erratic", "greedy", "careful", "erratic", "greedy"] },
    { name: "6 teams: 3 AI + 3 humans", nAI: 3, p: ["greedy", "careful", "erratic"] },
    { name: "4 AIs only", nAI: 4, p: [] },
    { name: "3 teams: 1 AI + 2 lazy", nAI: 1, p: ["lazy", "lazy"] },
  ];
  console.log("rating mode:", ratingMode);
  const only = (process.env.ONLY || "").split(",").filter(Boolean).map(Number);
  for (const [si, s] of sc.entries()) {
    if (only.length && !only.includes(si)) continue;
    let bad = 0, aiElim = 0, aiN = 0, hElim = 0, hN = 0, ended = 0, mins = 0, wins = 0; const byGroup = {};
    for (let i = 1; i <= runs; i++) {
      const r = runAuction({ seed: i * 7919 + s.nAI, nAI: s.nAI, proxies: s.p, ratingMode });
      if (r.room.results) ended++;
      bad += checkInvariants(r.room).length; mins += r.minutes;
      Object.entries(r.room.teamAssignments).forEach(([o, c]) => {
        const e = r.room.eliminated[c], isAI = o.startsWith("AI-");
        if (isAI) { aiN++; if (e) { aiElim++; byGroup[e.group] = (byGroup[e.group] || 0) + 1; } } else { hN++; if (e) hElim++; }
      });
      const top = r.room.results.teams[0]; if (top.isAI) wins++;
    }
    console.log(`${s.name.padEnd(28)} finished ${ended}/${runs}  invariant problems ${bad}  AI eliminated ${aiElim}/${aiN} ${JSON.stringify(byGroup)}  humans eliminated ${hElim}/${hN}  AI won ${wins}/${runs}  avg ${(mins / runs).toFixed(0)} min`);
  }
}
