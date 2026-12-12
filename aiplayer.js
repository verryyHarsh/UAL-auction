// aiplayer.js
// ─────────────────────────────────────────────────────────────────────────────
// Strategic AI bidders for the IPL auction.
//
// What makes these bots hard to beat
//   • Full information   – they read the live room: every team's squad, purse, role needs,
//                          and the exact list of players still to come under the hammer.
//   • Economic valuation – a player is worth a share of the purse, scaled by rating, by
//                          how badly the bidder needs the role, how scarce the role is in
//                          the remaining pool and whether better players are still coming.
//   • Safe squads        – a hard reserve guarantees an 11-player, rule-valid squad.
//   • Rival modelling    – estimates each rival's ceiling (needs, purse, observed habits).
//   • Tactics            – sniping at the last safe second, stealing uncontested players at
//                          base price, jump bids, deliberate price-pumping to drain a rival,
//                          denial bids against a starving rival, bluff and hesitation.
//   • Room awareness     – a different game plan for a 2-player duel than for an 8-team room.
//   • Personalities      – every bot gets its own archetype plus random jitter, so no two
//                          bots (and no two auctions) play alike.
//
// The server drives the bots through AuctionPlannerAIManager (see server.js):
//   onPlayerSelected / onBid / onPlayerSold / onPause / onResume / shutdown
// ─────────────────────────────────────────────────────────────────────────────
"use strict";

const { buildAuctionQueue } = require("./auctionPool");

// ───────────── Game rules (mirror public/js/auction2.js) ─────────────
const SQUAD_SIZE = 11;
const BID_WINDOW_MS = 10000; // clients restart a 10s clock on every event
const ALL_TEAMS = ["CSK", "MI", "RCB", "KKR", "DC", "SRH", "RR", "PK", "GT", "LSG"];
const GROUP_OF = { BAT: "BAT", "BAT WK": "WK", ALL: "ALL", FBOWL: "BOWL", SPIN: "BOWL" };
const GROUPS = ["BAT", "WK", "ALL", "BOWL"];
const MANDATORY = { BAT: 3, WK: 1, ALL: 1, BOWL: 4 };
const EXTRA_CAP = { BAT: 2, WK: 2, ALL: 2 }; // non-bowlers: mandatory + 2 at most

// ───────────── Valuation constants ─────────────
// Ratings can live on any scale (e.g. 5-10 from players.json). The bots never hard-code one:
// they measure the mean / spread of the actual auction pool and think in z-scores.
function ratingStats(players) {
  const rs = players.map((p) => parseFloat(p.rating)).filter((x) => Number.isFinite(x));
  if (rs.length < 3) return null;
  const mean = rs.reduce((a, b) => a + b, 0) / rs.length;
  const sd = Math.sqrt(rs.reduce((a, b) => a + (b - mean) * (b - mean), 0) / rs.length);
  return { mean, sd: Math.max(sd, 0.3) };
}
// used only if the pool is unknown: guess the scale from the rating itself
function fallbackStats(rating) {
  return rating <= 10 ? { mean: 7.8, sd: 1.2 } : { mean: 87.5, sd: 4.6 };
}
const GAMMA = 1.1; // how convex price is in rating (stars cost disproportionately more)
const W_BAR = Math.exp((GAMMA * GAMMA) / 2); // E[exp(gamma*z)] so an average player has weight ~1
const EXTRA_MULT = 0.72; // a player filling a non-mandatory slot is worth less
const FALLBACK_BASE = 0.5;
const RESERVE_PAD = 1.3; // reserve padding for mandatory fills (scarce roles sell above base)
const RESERVE_FLOOR = 0.55; // a contested late mandatory slot costs at least this share of the room's average purse-per-slot
const FILL_K = 0.75; // how pessimistic the bot is about filling its squad from its fair share of what's left

// ───────────── Small helpers ─────────────
const round2 = (x) => Math.round(x * 100) / 100;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const sigmoid = (x) => 1 / (1 + Math.exp(-x));

function stepAt(cur) {
  if (cur < 1) return 0.05;
  if (cur < 2) return 0.1;
  if (cur < 5) return 0.2;
  if (cur < 10) return 0.5;
  return 1;
}
function nextBidAmount(cur, base) {
  if (!cur) return round2(base);
  return round2(cur + stepAt(cur));
}
function snap(amount) {
  const s = stepAt(amount);
  return round2(Math.round(amount / s) * s);
}
const groupOf = (role) => GROUP_OF[role] || null;

// ───────────── Roster analysis & bidding rules ─────────────
function analyseRoster(players) {
  const counts = { BAT: 0, WK: 0, ALL: 0, BOWL: 0 };
  let spent = 0;
  let rating = 0;
  for (const p of players) {
    const g = groupOf(p.role);
    if (g) counts[g]++;
    spent += parseFloat(p.price) || 0;
    rating += parseFloat(p.rating) || 0;
  }
  const need = {};
  let mandatoryLeft = 0;
  for (const g of GROUPS) {
    need[g] = Math.max(0, MANDATORY[g] - counts[g]);
    mandatoryLeft += need[g];
  }
  const total = players.length;
  const slotsLeft = Math.max(0, SQUAD_SIZE - total);
  return {
    counts,
    need,
    mandatoryLeft,
    total,
    slotsLeft,
    extraSlots: Math.max(0, slotsLeft - mandatoryLeft),
    spent: round2(spent),
    rating,
  };
}

// Exact port of canBidForPlayer() from the client: can this squad legally bid for this role?
function canBid(roster, role) {
  const g = groupOf(role);
  if (!g || roster.slotsLeft <= 0) return false;
  const others = GROUPS.filter((x) => x !== g).reduce((s, x) => s + roster.need[x], 0);

  if (g === "BOWL") {
    if (roster.counts.BOWL < MANDATORY.BOWL) return true;
    return roster.slotsLeft > others;
  }
  const count = roster.counts[g];
  if (count >= MANDATORY[g] + EXTRA_CAP[g]) return false;
  if (count < MANDATORY[g]) return true;
  return roster.slotsLeft - others > 0;
}

// ───────────── Room-wide situational awareness ─────────────
function roomProfile(teamCount) {
  if (teamCount <= 2)
    // Duel: one rival, plenty of supply. Patient, surgical, pump-and-snipe, model the rival.
    return { name: "duel", scarcityWeight: 0.6, patience: 0.2, bluffBoost: 0.2, jumpBoost: 0.05, priceMult: 0.97 };
  if (teamCount <= 4)
    return { name: "small", scarcityWeight: 0.9, patience: 0.05, bluffBoost: 0.05, jumpBoost: 0, priceMult: 1.0 };
  if (teamCount <= 7)
    return { name: "mid", scarcityWeight: 1.15, patience: -0.05, bluffBoost: -0.05, jumpBoost: 0.05, priceMult: 1.02 };
  // Crowded: roles run dry, waiting is dangerous, pumping is risky. Secure mandatory roles early.
  return { name: "crowded", scarcityWeight: 1.4, patience: -0.2, bluffBoost: -0.15, jumpBoost: 0.05, priceMult: 1.04 };
}

function buildIntel(room, queueInfo) {
  const teams = {};
  for (const [owner, code] of Object.entries(room.teamAssignments || {})) {
    const td = (room.teamData || {})[code];
    const players = (td && td.players) || [];
    const roster = analyseRoster(players);
    teams[code] = {
      code,
      owner,
      isAI: owner.startsWith("AI-"),
      eliminated: !!(room.eliminated && room.eliminated[code]),
      players,
      roster,
      budgetLeft: round2(room.budget - roster.spent),
    };
  }

  const upcoming = queueInfo.upcoming;
  const supply = {};
  const upBase = {};
  for (const g of GROUPS) {
    supply[g] = { count: 0, ratings: [] };
    upBase[g] = [];
  }
  for (const p of upcoming) {
    const g = groupOf(p.role);
    if (!g) continue;
    supply[g].count++;
    supply[g].ratings.push(p.rating);
    upBase[g].push({ id: p.id, base: p.basePrice });
  }
  for (const g of GROUPS) upBase[g].sort((a, b) => a.base - b.base);
  const upBaseAll = upcoming.map((p) => ({ id: p.id, base: p.basePrice })).sort((a, b) => a.base - b.base);

  const demand = { BAT: 0, WK: 0, ALL: 0, BOWL: 0 };
  let slotsLeftAll = 0;
  let budgetLeftAll = 0;
  let teamCount = 0;
  for (const t of Object.values(teams)) {
    if (t.eliminated) continue; // eliminated teams cannot buy anything any more
    teamCount++;
    if (t.roster.slotsLeft <= 0) continue;
    slotsLeftAll += t.roster.slotsLeft;
    budgetLeftAll += t.budgetLeft;
    for (const g of GROUPS) demand[g] += t.roster.need[g];
  }

  return {
    teams,
    teamCount,
    rMean: queueInfo.stats.mean,
    rSd: queueInfo.stats.sd,
    profile: roomProfile(teamCount),
    knownQueue: queueInfo.known,
    upcoming,
    supply,
    upBase,
    upBaseAll,
    demand,
    slotsLeftAll,
    market: { perSlot: budgetLeftAll / Math.max(1, slotsLeftAll) },
  };
}

// Safe estimate of what it costs to complete a legal squad AFTER buying `player` (hard purse reserve).
// Cheapest bases, padded for competition: scarce roles sell above base price.
function minFillCost(team, player, intel) {
  const pg = groupOf(player.role);
  const need = { ...team.roster.need };
  if (pg && need[pg] > 0) need[pg]--;
  const slots = team.roster.slotsLeft - 1;
  if (slots <= 0) return 0;

  let cost = 0;
  let filled = 0;
  const used = new Set();
  for (const g of GROUPS) {
    const list = intel.upBase[g] || [];
    const tight = intel.supply[g].count > 0 ? intel.demand[g] / intel.supply[g].count : 2;
    const pad = RESERVE_PAD * (1 + clamp(tight, 0, 1.2) * 0.8);
    const floor = tight > 0.5 ? RESERVE_FLOOR * intel.market.perSlot : 0;
    for (let i = 0; i < need[g]; i++) {
      cost += Math.max(list[i] ? list[i].base * pad + 0.1 : FALLBACK_BASE * pad, floor);
      if (list[i]) used.add(list[i].id);
      filled++;
    }
  }
  const extras = slots - filled;
  if (extras > 0) {
    const rest = intel.upBaseAll.filter((x) => !used.has(x.id));
    for (let i = 0; i < extras; i++) cost += rest[i] ? rest[i].base * 1.1 : FALLBACK_BASE;
  }
  return round2(cost);
}

// What is this player worth to this team (before personality)? Used for me AND for rivals.
function valueFor(team, player, intel) {
  const g = groupOf(player.role);
  const r = team.roster;
  const rating = parseFloat(player.rating);
  const base = parseFloat(player.basePrice);

  const minFill = minFillCost(team, player, intel);
  const hardMax = Math.max(0, round2(team.budgetLeft - minFill));

  const perSlot = team.budgetLeft / Math.max(1, r.slotsLeft);
  const anchor = 0.6 * perSlot + 0.4 * intel.market.perSlot;
  const z = (rating - intel.rMean) / intel.rSd;
  const weight = Math.exp(GAMMA * z) / W_BAR;
  const neutralFair = anchor * weight; // value ignoring role need

  const needsMandatory = r.need[g] > 0;
  let roleMult = needsMandatory ? 1.0 : EXTRA_MULT;
  if (!needsMandatory && r.counts[g] > MANDATORY[g]) roleMult *= 0.8; // 2nd+ extra of same kind

  let scar = 1;
  let panic = false;
  let betterMult = 1;
  let fillMult = 1;
  if (intel.knownQueue) {
    const supplyUp = intel.supply[g].count;
    const demand = intel.demand[g];
    // How many mandatory slots chase the remaining supply (this player included)?
    const tight = demand / Math.max(1, supplyUp + 1);
    scar = 1 + clamp((tight - 0.7) * 0.9, -0.2, 0.7) * intel.profile.scarcityWeight;
    if (needsMandatory && supplyUp + 1 <= r.need[g]) panic = true; // every remaining one must be mine

    const betterCount = intel.supply[g].ratings.filter((x) => x >= rating + 0.33 * intel.rSd).length;
    const teamsNeeding = Object.values(intel.teams).filter((t) => !t.eliminated && t.roster.need[g] > 0).length || 1;
    if (betterCount >= 2 * teamsNeeding) betterMult = 0.85; // better ones will come, be patient
    else if (betterCount === 0) betterMult = 1.08; // best of what's left

    // If the whole pool barely covers everyone's empty slots, every body counts
    const supplyTotal = intel.upcoming.length + 1;
    const tightAll = intel.slotsLeftAll / Math.max(1, supplyTotal);
    if (tightAll > 0.85) fillMult = 1 + clamp((tightAll - 0.85) * 1.6, 0, 0.4);
  }

  const fair = Math.max(0, neutralFair * roleMult * scar * betterMult * fillMult);
  return { fair, neutralFair, hardMax, minFill, needsMandatory, panic, base, group: g };
}

// ───────────── Opponent memory (shared by all bots in a room) ─────────────
class OpponentMemory {
  constructor() {
    this.teams = {};
  }
  get(code, isAI) {
    if (!this.teams[code]) this.teams[code] = { aggr: isAI ? 1.0 : 1.1, n: 0 };
    return this.teams[code];
  }
  aggression(code, isAI) {
    return this.get(code, isAI).aggr;
  }
  // ratio = how far above/below my estimate of their fair value they actually went
  observe(code, isAI, ratio) {
    const t = this.get(code, isAI);
    t.aggr = clamp(0.8 * t.aggr + 0.2 * ratio, 0.6, 1.8);
    t.n++;
  }
}

// ───────────── Personalities ─────────────
const ARCHETYPES = {
  sniper: { aggression: 0.45, patience: 0.85, bluff: 0.15, jump: 0.1, discipline: 0.8, denial: 0.3, starLove: 0.4, skip: 0.04 },
  shark: { aggression: 0.85, patience: 0.25, bluff: 0.35, jump: 0.45, discipline: 0.55, denial: 0.6, starLove: 0.7, skip: 0.03 },
  valueHunter: { aggression: 0.35, patience: 0.6, bluff: 0.1, jump: 0.05, discipline: 0.95, denial: 0.2, starLove: 0.3, skip: 0.06 },
  gambler: { aggression: 0.7, patience: 0.4, bluff: 0.6, jump: 0.35, discipline: 0.4, denial: 0.5, starLove: 0.8, skip: 0.08 },
  strategist: { aggression: 0.55, patience: 0.55, bluff: 0.3, jump: 0.2, discipline: 0.75, denial: 0.55, starLove: 0.5, skip: 0.05 },
};
const ARCHETYPE_NAMES = Object.keys(ARCHETYPES);

// ───────────── One strategic bidder ─────────────
class StrategicBidder {
  constructor({ owner, teamName, archetype, rng }) {
    this.owner = owner;
    this.teamName = teamName;
    this.behavior = archetype; // kept for log/compat
    this.rng = rng;
    this.traits = {};
    for (const [k, v] of Object.entries(ARCHETYPES[archetype])) {
      this.traits[k] = clamp(v + (rng() - 0.5) * 0.24, 0, 1);
    }
    this.mood = 0; // -0.12 .. +0.12; frustration makes the bot hungrier, big overpays make it cautious
    this.bidUps = {}; // playerId -> pumps made
    this.players = []; // compat only
  }

  // ----- rivals -----
  estimateRival(ctx, team, player) {
    const rv = valueFor(team, player, ctx.intel);
    if (rv.panic) return Math.min(team.budgetLeft, rv.hardMax);
    const aggr = ctx.memory.aggression(team.code, team.isAI);
    return Math.min(team.budgetLeft, rv.fair * aggr * 1.08);
  }

  assessRivals(ctx, nextAmt) {
    const p = ctx.player;
    let ceiling = 0;
    let hardCeiling = 0; // purely budget-based: nobody can bid above this
    let interested = 0;
    let starving = false;
    const g = groupOf(p.role);
    for (const t of Object.values(ctx.intel.teams)) {
      if (t.code === this.teamName || t.eliminated || t.roster.slotsLeft <= 0) continue;
      if (!canBid(t.roster, p.role)) continue;
      hardCeiling = Math.max(hardCeiling, t.budgetLeft);
      const est = this.estimateRival(ctx, t, p);
      ceiling = Math.max(ceiling, est);
      if (est >= nextAmt - 1e-9) interested++;
      if (ctx.intel.knownQueue && t.roster.need[g] > 0 && ctx.intel.supply[g].count + 1 <= ctx.intel.demand[g]) starving = true;
    }
    return { ceiling, hardCeiling, interested, starving };
  }

  // ----- valuation -----
  evaluate(ctx, nextAmt) {
    const me = ctx.intel.teams[this.teamName];
    const p = ctx.player;
    const T = this.traits;
    const prof = ctx.intel.profile;
    const v = valueFor(me, p, ctx.intel);

    let res = v.fair * (1 + (T.aggression - 0.5) * 0.3) * prof.priceMult * (1 + this.mood);
    const z = (parseFloat(p.rating) - ctx.intel.rMean) / ctx.intel.rSd;
    if (z > 0.8) res *= 1 + 0.18 * T.starLove * (z - 0.8); // star power

    const riv = this.assessRivals(ctx, nextAmt);

    // Denial: a rival is about to be starved of this role. Take it if I can use it.
    if (riv.starving && me.roster.slotsLeft > me.roster.mandatoryLeft) {
      res = Math.max(res, v.neutralFair * (0.9 + 0.35 * T.denial));
    }
    // Completion floor: if my fair share of what is still to come cannot fill my squad, bodies matter.
    // (Without this, star-focused valuations price scrubs below base and nobody would bid for them.)
    let fillUrgent = false;
    if (!ctx.intel.knownQueue) {
      res = Math.max(res, v.base);
    } else {
      const intel = ctx.intel;
      const g = v.group;
      const incomplete = Object.values(intel.teams).filter((t) => !t.eliminated && t.roster.slotsLeft > 0).length || 1;
      const eligibleUp = intel.upcoming.filter((q) => canBid(me.roster, q.role)).length;
      const totalShort = me.roster.slotsLeft - 1 > FILL_K * (eligibleUp / incomplete);
      const teamsNeedingG = Object.values(intel.teams).filter((t) => !t.eliminated && t.roster.need[g] > 0).length || 1;
      const groupShort = me.roster.need[g] > 0 && me.roster.need[g] - 1 > FILL_K * (intel.supply[g].count / teamsNeedingG);
      if (totalShort || groupShort) {
        fillUrgent = true;
        res = Math.max(res, Math.min(v.hardMax, v.base * 1.5 + 0.2));
      }
    }
    if (v.panic) res = v.hardMax;
    res = Math.min(res, v.hardMax);

    return { ...v, ...riv, res: round2(res), fillUrgent };
  }

  shouldBidUp(ctx, ev, nextAmt, me) {
    const p = ctx.player;
    const cur = ctx.currentBid;
    if (!cur) return false;
    const leader = ctx.intel.teams[ctx.room.teamAssignments[ctx.highestBidder]];
    if (!leader || leader.code === this.teamName) return false;

    const T = this.traits;
    const prof = ctx.intel.profile;
    if (this.rng() > clamp(T.bluff + prof.bluffBoost, 0, 0.85)) return false;
    if ((this.bidUps[p.id] || 0) >= 2) return false;
    if (me.roster.extraSlots < 1) return false; // never burn a mandatory slot on a bluff
    if ((parseFloat(p.rating) - ctx.intel.rMean) / ctx.intel.rSd < -0.22) return false; // must be a player I can live with

    const cap = ev.neutralFair * (0.95 + 0.3 * T.bluff + 0.15 * (T.aggression - 0.5));
    if (nextAmt > cap) return false;
    if (me.budgetLeft - nextAmt - ev.minFill < 0.25 * me.budgetLeft) return false; // stay liquid

    // Does it hurt the leader? (needs the role, or is a top competitor)
    const g = ev.group;
    const hurts = leader.roster.need[g] > 0 || leader.roster.rating >= me.roster.rating;
    if (!hurts) return false;

    // Will the leader plausibly keep going past my price? If not I would be stuck with him.
    const leaderEst = this.estimateRival(ctx, leader, p);
    const foldP = sigmoid((nextAmt - leaderEst) / (0.12 * Math.max(1, leaderEst)));
    return foldP < 0.3 + 0.2 * T.bluff;
  }

  // ----- the decision -----
  decide(ctx) {
    const me = ctx.intel.teams[this.teamName];
    const p = ctx.player;
    if (!me || !p || me.eliminated || me.roster.slotsLeft <= 0) return null;
    if (ctx.highestBidder === this.owner) return null; // already leading
    if (!canBid(me.roster, p.role)) return null;

    const cur = ctx.currentBid || 0;
    const base = parseFloat(p.basePrice);
    const nextAmt = nextBidAmount(cur, base);
    const ev = this.evaluate(ctx, nextAmt);
    if (nextAmt > ev.hardMax + 1e-9) return null; // would break the squad's budget

    const elapsed = ctx.now - ctx.lastEventAt;
    const timeLeft = BID_WINDOW_MS - elapsed;
    const safety = 1500 + this.rng() * 600; // never act inside the last ~1.5-2.1s (clock drift / lag)
    const latest = timeLeft - safety;
    if (latest < 150) return null;

    const T = this.traits;
    const prof = ctx.intel.profile;
    let intent = null;
    let reason = "";

    if (nextAmt <= ev.res) {
      // casual "didn't spot it" skip, only for non-critical purchases
      if (!ev.panic && !ev.needsMandatory && this.rng() < T.skip) return null;
      intent = "win";
      reason = ev.panic ? "must-have" : ev.fillUrgent ? "fill" : ev.needsMandatory ? "need" : "value";
    } else if (this.shouldBidUp(ctx, ev, nextAmt, me)) {
      intent = "bidup";
      reason = "bid-up";
    }
    if (!intent) return null;

    // ----- how much -----
    let amount = nextAmt;
    if (intent === "win") {
      const inc = stepAt(Math.max(cur, nextAmt - 0.0001));
      const steps = Math.floor((ev.res - nextAmt) / inc + 1e-9);
      const hot = cur > 0 && ev.interested >= 1;
      const jumpP = clamp(T.jump + prof.jumpBoost, 0, 0.7);
      if (hot && steps >= 4 && this.rng() < jumpP) {
        const k = 1 + Math.floor(this.rng() * Math.min(3, steps - 2));
        amount = snap(nextAmt + k * inc);
        if (amount < nextAmt) amount = nextAmt;
        amount = Math.min(amount, ev.res, ev.hardMax);
        if (amount > nextAmt) reason += "+jump";
      }
    }

    // ----- when -----
    const late = clamp(T.patience + prof.patience + (this.rng() - 0.5) * 0.3, 0, 1);
    const noRivals = ev.hardCeiling < nextAmt - 1e-9 || ev.interested === 0;
    let target;
    if (intent === "bidup") {
      target = 500 + this.rng() * 1100;
    } else if (cur > 0) {
      // answering someone: aggressors reply fast, snipers wait for the last safe seconds
      if (late > 0.62 && !ev.panic) target = timeLeft - (2000 + this.rng() * 1700);
      else target = 600 + this.rng() * 1800 * (1 - T.aggression * 0.5);
    } else if (noRivals && !ev.panic) {
      // nobody wants him: steal him at base at the last safe moment
      target = timeLeft - (1900 + this.rng() * 1300);
      reason = "steal";
    } else if (ev.panic || ev.needsMandatory) {
      target = 500 + this.rng() * 1200;
    } else if (late > 0.62) {
      target = timeLeft - (2200 + this.rng() * 2200);
    } else {
      target = 800 + this.rng() * 2200;
    }
    const delayMs = clamp(target, 350, latest);

    return { kind: "bid", amount, delayMs, intent, reason, playerId: p.id, ev };
  }

  afterBid(plan) {
    if (plan.intent === "bidup") this.bidUps[plan.playerId] = (this.bidUps[plan.playerId] || 0) + 1;
  }

  // called when a player is sold (or goes unsold): bots learn from the outcome
  observeResult({ participated, won, overpay }) {
    if (!participated) {
      this.mood *= 0.8;
      return;
    }
    if (won) this.mood = clamp(this.mood * 0.8 - (overpay > 1.15 ? 0.03 : 0), -0.12, 0.12);
    else this.mood = clamp(this.mood * 0.9 + 0.025, -0.12, 0.12);
  }
}

// ───────────── Manager: runs all bots of one room ─────────────
const realClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
};

class AuctionPlannerAIManager {
  constructor(opts = {}) {
    this.aiPlayers = {};
    this.aiCount = 0;
    this.clock = opts.clock || realClock;
    this.rng = opts.rng || Math.random;
    this.verbose = opts.verbose !== false;
    this.memory = new OpponentMemory();
    this.placeBid = null;
    this.pending = [];
    this.version = 0;
    this.paused = false;
    this.pausedElapsed = 0;
    this.active = false;
    this.lastEventAt = 0;
    this.bids = [];
    this.queue = null;
    this.queueTeamCount = -1;
    this.queueStats = null;
    this.stats = {};
  }

  // ---- setup (signature unchanged for server.js) ----
  init(roomCode, humanCount, aiCount, budget, roomManager) {
    this.roomCode = roomCode;
    this.budget = budget;
    this.roomManager = roomManager;
    this.aiCount = aiCount;

    const used = new Set();
    const room = roomManager.rooms[roomCode];
    if (room) Object.values(room.teamAssignments || {}).forEach((t) => used.add(t));

    // distinct archetypes first, then repeat; order shuffled per room
    const pool = [...ARCHETYPE_NAMES].sort(() => this.rng() - 0.5);
    for (let i = 1; i <= aiCount; i++) {
      let team = ALL_TEAMS.find((t) => !used.has(t));
      if (!team) team = ALL_TEAMS[(i - 1) % ALL_TEAMS.length];
      used.add(team);

      const name = `AI-Player${i}`;
      const archetype = pool[(i - 1) % pool.length];
      this.aiPlayers[name] = new StrategicBidder({ owner: name, teamName: team, archetype, rng: this.rng });
      if (this.verbose) console.log(`🤖 Created ${name} (${team}) – style: ${archetype}`);
    }
    return this.aiPlayers;
  }

  // The server gives us a function that validates and applies a bid; returns true if accepted
  attach({ placeBid }) {
    this.placeBid = placeBid;
  }

  getRoom() {
    return this.roomManager && this.roomManager.rooms[this.roomCode];
  }

  // ---- knowledge of upcoming players ----
  ensureQueue(room) {
    const teamCount = Object.keys(room.teamAssignments || {}).length;
    if (!this.queue || this.queueTeamCount !== teamCount) {
      try {
        this.queue = buildAuctionQueue(this.roomCode, teamCount, room.ratingMode);
      } catch (e) {
        this.queue = [];
      }
      this.queueStats = ratingStats(this.queue);
      this.queueTeamCount = teamCount;
    }
  }

  queueInfo(room) {
    this.ensureQueue(room);
    const cur = room.currentPlayer;
    const idx = cur ? this.queue.findIndex((p) => p.id === cur.id) : -1;
    if (idx < 0) {
      const r = cur ? parseFloat(cur.rating) : 8;
      return { known: false, upcoming: [], stats: this.queueStats || fallbackStats(r) };
    }
    const sold = room.playerTeams || {};
    return {
      known: true,
      upcoming: this.queue.slice(idx + 1).filter((p) => !sold[p.id]),
      stats: this.queueStats || fallbackStats(parseFloat(cur.rating)),
    };
  }

  intel(room) {
    return buildIntel(room, this.queueInfo(room));
  }

  // ---- events from the server ----
  onPlayerSelected() {
    const room = this.getRoom();
    if (!room || !room.currentPlayer) return;
    this.active = true;
    this.paused = false;
    this.version++;
    this.lastEventAt = this.clock.now();
    this.bids = [];
    this.planAll();
  }

  onBid({ bidder, team, amount }) {
    const room = this.getRoom();
    if (!room || !room.currentPlayer) return;
    let fairFor = null;
    try {
      const intel = this.intel(room);
      const t = intel.teams[team];
      if (t) fairFor = valueFor(t, normalisePlayer(room.currentPlayer), intel).fair;
    } catch (e) {}
    this.bids.push({ owner: bidder, team, amount, fairFor });
    this.version++;
    this.lastEventAt = this.clock.now();
    this.planAll();
  }

  onPlayerSold({ team, price }) {
    this.clearTimers();
    this.active = false;
    this.version++;
    const room = this.getRoom();
    const isAI = (code) => Object.entries((room && room.teamAssignments) || {}).some(([o, c]) => c === code && o.startsWith("AI-"));

    // what each team's final stand was, relative to what we thought they should pay
    const last = {};
    for (const b of this.bids) last[b.team] = b;
    for (const [code, b] of Object.entries(last)) {
      if (b.fairFor && b.fairFor > 0.2) this.memory.observe(code, isAI(code), b.amount / b.fairFor);
    }
    for (const agent of Object.values(this.aiPlayers)) {
      const mine = last[agent.teamName];
      const won = team === agent.teamName;
      agent.observeResult({
        participated: !!mine,
        won,
        overpay: won && mine && mine.fairFor ? parseFloat(price) / mine.fairFor : 1,
      });
    }
  }

  onPause() {
    this.paused = true;
    this.pausedElapsed = this.clock.now() - this.lastEventAt;
    this.clearTimers();
  }

  onResume() {
    if (!this.paused) return;
    this.paused = false;
    this.lastEventAt = this.clock.now() - (this.pausedElapsed || 0);
    this.version++;
    this.planAll();
  }

  shutdown() {
    this.clearTimers();
    this.active = false;
  }

  clearTimers() {
    for (const t of this.pending) this.clock.clearTimeout(t);
    this.pending = [];
  }

  // ---- planning ----
  planAll() {
    this.clearTimers();
    if (this.paused || !this.active || !this.placeBid) return;
    const room = this.getRoom();
    if (!room || !room.currentPlayer || !(room.auctionState && room.auctionState.started)) return;

    const intel = this.intel(room);
    const player = normalisePlayer(room.currentPlayer);
    const ctx = {
      room,
      intel,
      player,
      memory: this.memory,
      currentBid: room.currentBid || 0,
      highestBidder: room.highestBidder,
      now: this.clock.now(),
      lastEventAt: this.lastEventAt,
    };
    const ver = this.version;

    for (const agent of Object.values(this.aiPlayers)) {
      let plan = null;
      try {
        plan = agent.decide(ctx);
      } catch (e) {
        console.error(`🤖 ${agent.owner} decision error:`, e);
      }
      if (!plan) continue;
      const t = this.clock.setTimeout(() => this.fire(agent, plan, ver), plan.delayMs);
      this.pending.push(t);
    }
  }

  fire(agent, plan, ver) {
    if (ver !== this.version || this.paused || !this.active) return;
    const room = this.getRoom();
    if (!room || !room.currentPlayer || room.currentPlayer.id !== plan.playerId) return;
    const ok = this.placeBid(this.roomCode, agent.owner, plan.amount);
    if (ok) {
      agent.afterBid(plan);
      for (const tag of plan.reason.split("+")) this.stats[tag] = (this.stats[tag] || 0) + 1;
      if (this.verbose)
        console.log(`🤖 ${agent.owner} (${agent.teamName}, ${agent.behavior}) bids ₹${plan.amount}Cr for ${room.currentPlayer.name} [${plan.reason}]`);
    }
  }

  // ---- compatibility with the old API ----
  getAIPlayer(username) {
    return this.aiPlayers[username];
  }
  getAllAIPlayers() {
    return Object.values(this.aiPlayers);
  }
  processBids() {
    return [];
  }
  updateAIPlayer() {}
  getAITeams() {
    const room = this.getRoom();
    const teams = {};
    for (const ai of Object.values(this.aiPlayers)) {
      const td = room && room.teamData && room.teamData[ai.teamName];
      const players = (td && td.players) || [];
      teams[ai.teamName] = {
        owner: ai.owner,
        players,
        totalSpent: players.reduce((s, p) => s + (parseFloat(p.price) || 0), 0),
        totalRating: players.reduce((s, p) => s + (parseFloat(p.rating) || 0), 0),
        isAI: true,
      };
    }
    return teams;
  }
}

function normalisePlayer(p) {
  return { ...p, rating: parseFloat(p.rating) || 0, basePrice: parseFloat(p.basePrice) || FALLBACK_BASE };
}

module.exports = {
  AuctionPlannerAIManager,
  StrategicBidder,
  _internals: { ratingStats, fallbackStats, groupOf, analyseRoster, canBid, nextBidAmount, stepAt, buildIntel, valueFor, minFillCost, roomProfile, ARCHETYPES, SQUAD_SIZE, BID_WINDOW_MS, GROUPS },
};
