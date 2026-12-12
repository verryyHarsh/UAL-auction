// auctionEngine.js
// ─────────────────────────────────────────────────────────────────────────────
// The auction is run by the SERVER, not by the admin's browser.
//
//   • It owns the player queue, the 10 second bidding clock, selling, unsold players,
//     round-end elimination checks, pause / resume and the end of the auction.
//   • Browsers only display what the server tells them, so ANY client can refresh at any
//     time and simply re-syncs from snapshot() - nothing restarts from the first player.
//
// ELIMINATION: each team must own a minimum number of players per category. Right after
// the LAST player of a category's round is resolved (before the next round begins) every
// team still short of the minimum is eliminated:
//      batsmen   3   after the BAT round
//      keeper    1   after the BAT WK round
//      all-round 1   after the ALL round
//      bowlers   4   after the final bowling round (pace + spin count together)
// ─────────────────────────────────────────────────────────────────────────────
"use strict";

const { buildAuctionQueue, CATEGORY_ORDER } = require("./auctionPool");
const { buildResults } = require("./resultsBuilder");
const { _internals: AI } = require("./aiplayer");

const SCALE = parseFloat(process.env.AUCTION_TIME_SCALE) > 0 ? parseFloat(process.env.AUCTION_TIME_SCALE) : 1; // tests only
const ms = (n) => Math.max(1, Math.round(n * SCALE));

const BID_WINDOW_MS = ms(10000); // clock restarts on every bid
const SOLD_GAP_MS = ms(2000);
const UNSOLD_GAP_MS = ms(1200);
const ROUND_GAP_MS = ms(3000); // a round just finished (no eliminations)
const ELIMINATION_GAP_MS = ms(6500); // time to read who was eliminated
const START_DELAY_MS = ms(900);
const RESUME_MIN_WINDOW_MS = ms(5000); // an auto-resumed bidding window never restarts with less than this
const SQUAD_SIZE = 11;

const GROUP_OF = { BAT: "BAT", "BAT WK": "WK", ALL: "ALL", FBOWL: "BOWL", SPIN: "BOWL" };

// minimum players per category that a team must own by the end of that category's round
const RULES = {
  BAT: { need: 3, label: "Batsmen", single: "batsman", plural: "batsmen" },
  WK: { need: 1, label: "Wicketkeeper", single: "wicketkeeper", plural: "wicketkeepers" },
  ALL: { need: 1, label: "All-rounder", single: "all-rounder", plural: "all-rounders" },
  BOWL: { need: 4, label: "Bowlers", single: "bowler", plural: "bowlers" },
};

const realClock = {
  now: () => Date.now(),
  setTimeout: (fn, t) => setTimeout(fn, t),
  clearTimeout: (h) => clearTimeout(h),
};

class AuctionEngine {
  constructor({ io, roomCode, room, clock }) {
    this.io = io;
    this.roomCode = roomCode;
    this.room = room;
    this.clock = clock || realClock;

    this.queue = [];
    this.idx = -1; // queue position of the player on the block (or just resolved)
    this.lastIndexOfGroup = {};
    this.phase = "idle"; // idle | bidding | gap | ended
    this.paused = false;
    this.autoPaused = false;
    this.finished = false;

    this.task = null; // the single pending timer: { fn, due, kind, handle }
    this.frozen = null; // a task suspended by pause()
  }

  // ───────────────────────── helpers ─────────────────────────
  emit(event, payload) {
    this.io.to(this.roomCode).emit(event, payload);
  }

  get ai() {
    return this.room.aiManager || null;
  }

  teamCodes() {
    return Object.values(this.room.teamAssignments || {});
  }

  ownerOf(code) {
    return Object.keys(this.room.teamAssignments || {}).find((u) => this.room.teamAssignments[u] === code);
  }

  teamPlayers(code) {
    return ((this.room.teamData || {})[code] || {}).players || [];
  }

  isEliminated(code) {
    return !!(this.room.eliminated && this.room.eliminated[code]);
  }

  activeTeamCodes() {
    return this.teamCodes().filter((c) => !this.isEliminated(c));
  }

  countGroup(code, group) {
    return this.teamPlayers(code).filter((p) => GROUP_OF[p.role] === group).length;
  }

  // ───────────────────────── timers ─────────────────────────
  schedule(delay, fn, kind) {
    this.clearTask();
    const task = { fn, kind, due: this.clock.now() + delay, handle: null };
    task.handle = this.clock.setTimeout(() => {
      if (this.task === task) this.task = null;
      fn();
    }, delay);
    this.task = task;
  }

  clearTask() {
    if (this.task) this.clock.clearTimeout(this.task.handle);
    this.task = null;
  }

  remainingMs() {
    if (this.paused) return this.frozen && this.frozen.kind === "expire" ? this.frozen.remaining : 0;
    if (this.task && this.task.kind === "expire") return Math.max(0, this.task.due - this.clock.now());
    return 0;
  }

  // ───────────────────────── lifecycle ─────────────────────────
  start() {
    const room = this.room;
    if (this.phase !== "idle") return false;

    const teamCount = Object.keys(room.teamAssignments || {}).length;
    this.queue = buildAuctionQueue(this.roomCode, teamCount, room.ratingMode).map((p) => ({
      ...p,
      rating: Number(p.rating).toFixed(1),
    }));
    this.idx = -1;
    this.lastIndexOfGroup = {};
    this.queue.forEach((p, i) => {
      this.lastIndexOfGroup[GROUP_OF[p.role]] = i;
    });

    room.eliminated = {};
    room.playerTeams = room.playerTeams || {};
    room.teamData = room.teamData || {};
    room.paused = false;
    room.currentPlayer = null;
    room.currentBid = 0;
    room.highestBidder = null;
    room.auctionState = { started: true, ended: false, currentCategoryIndex: 0, currentPlayerIndex: -1, totalPlayers: this.queue.length };

    this.phase = "gap";
    this.emit("auctionStarted", { total: this.queue.length });
    this.schedule(START_DELAY_MS, () => this.next(), "next");
    return true;
  }

  // put the next unsold player on the block, or finish
  next() {
    if (this.finished) return;
    const room = this.room;

    // everybody who is still in the race has a full squad -> nothing left to do
    const active = this.activeTeamCodes();
    if (active.length === 0 || active.every((c) => this.teamPlayers(c).length >= SQUAD_SIZE)) {
      this.finish(active.length === 0 ? "everyone-eliminated" : "all-complete");
      return;
    }

    let i = this.idx + 1;
    while (i < this.queue.length && room.playerTeams[this.queue[i].id]) i++;
    if (i >= this.queue.length) {
      this.finish("queue-exhausted");
      return;
    }

    this.idx = i;
    const player = this.queue[i];
    room.currentPlayer = player;
    room.currentBid = 0;
    room.highestBidder = null;
    room.auctionState.currentPlayerIndex = i;
    room.auctionState.currentCategoryIndex = Math.max(0, CATEGORY_ORDER.indexOf(player.role));

    this.phase = "bidding";
    this.schedule(BID_WINDOW_MS, () => this.expire(), "expire");

    this.emit("playerSelected", { ...player, remainingMs: BID_WINDOW_MS, ...this.progress() });
    if (this.ai) this.ai.onPlayerSelected();
  }

  // bidding window ran out
  expire() {
    if (this.finished || this.paused) return;
    const room = this.room;
    if (!room.currentPlayer) return;
    if (room.highestBidder) this.sell();
    else this.unsold();
  }

  sell() {
    const room = this.room;
    const p = room.currentPlayer;
    const bidder = room.highestBidder;
    const team = room.teamAssignments[bidder];
    const price = room.currentBid;

    room.playerTeams[p.id] = { team, price };
    const td = (room.teamData[team] = room.teamData[team] || { players: [], totalSpent: 0, totalRating: 0 });
    td.players.push({
      playerId: p.id,
      playerName: p.name,
      price,
      role: p.role,
      rating: parseFloat(p.rating),
      basePrice: parseFloat(p.basePrice),
    });
    td.totalSpent = td.players.reduce((s, x) => s + (parseFloat(x.price) || 0), 0);
    td.totalRating = td.players.reduce((s, x) => s + (parseFloat(x.rating) || 0), 0);

    if (this.ai) this.ai.onPlayerSold({ team, price, playerId: p.id });

    this.emit("playerSold", {
      playerId: p.id,
      team,
      price,
      playerName: p.name,
      role: p.role,
      rating: p.rating,
      basePrice: p.basePrice,
      bidder,
    });
    this.emit("teamDataUpdated", room.teamData);

    this.afterResolve(SOLD_GAP_MS);
  }

  unsold() {
    const room = this.room;
    const p = room.currentPlayer;
    if (this.ai) this.ai.onPlayerSold({ team: null, price: 0, playerId: p.id });
    this.emit("playerUnsold", { playerId: p.id, playerName: p.name, role: p.role });
    this.afterResolve(UNSOLD_GAP_MS);
  }

  // a player has been resolved: clear the block, run round-end checks, schedule the next player
  afterResolve(defaultGap) {
    const room = this.room;
    const resolvedRole = this.queue[this.idx].role;
    const group = GROUP_OF[resolvedRole];

    room.currentPlayer = null;
    room.currentBid = 0;
    room.highestBidder = null;
    this.phase = "gap";

    let gap = defaultGap;
    if (this.lastIndexOfGroup[group] === this.idx && RULES[group]) {
      const out = this.runEliminations(group, resolvedRole);
      gap = out.length ? ELIMINATION_GAP_MS : Math.max(defaultGap, ROUND_GAP_MS);
    }
    this.schedule(gap, () => this.next(), "next");
  }

  // ───────────────────────── elimination ─────────────────────────
  runEliminations(group, roundRole) {
    const rule = RULES[group];
    const room = this.room;
    const eliminatedNow = [];

    for (const code of this.activeTeamCodes()) {
      const had = this.countGroup(code, group);
      if (had < rule.need) {
        const record = {
          team: code,
          owner: this.ownerOf(code),
          group,
          label: rule.label,
          need: rule.need,
          had,
          reason: `Needed ${rule.need} ${rule.need === 1 ? rule.single : rule.plural}, finished the round with ${had}`,
          atIndex: this.idx,
          at: new Date().toISOString(),
        };
        room.eliminated[code] = record;
        eliminatedNow.push(record);
      }
    }

    this.emit("roundComplete", {
      group,
      role: roundRole,
      label: rule.label,
      need: rule.need,
      eliminated: eliminatedNow,
      advancing: this.activeTeamCodes(),
      eliminatedAll: room.eliminated,
    });
    return eliminatedNow;
  }

  // ───────────────────────── bidding ─────────────────────────
  placeBid(username, rawAmount) {
    const room = this.room;
    const fail = (error) => ({ ok: false, error });

    if (this.finished || !room.auctionState || !room.auctionState.started) return fail("The auction is not running");
    if (this.paused) return fail("The auction is paused");
    if (this.phase !== "bidding" || !room.currentPlayer) return fail("No player is on the block right now");

    const team = room.teamAssignments[username];
    if (!team) return fail("Hosts and spectators cannot bid");
    if (this.isEliminated(team)) return fail("Your team has been eliminated and can no longer bid");
    if (room.highestBidder === username) return fail("You are already the highest bidder");

    const amount = parseFloat(rawAmount);
    if (!(amount > room.currentBid)) return fail("Bid must be higher than current bid");

    const roster = AI.analyseRoster(this.teamPlayers(team));
    if (roster.slotsLeft <= 0) return fail("Your squad already has 11 players");
    if (!AI.canBid(roster, room.currentPlayer.role)) {
      return fail(`Your squad cannot take another ${room.currentPlayer.role} right now - you must keep room for your compulsory roles`);
    }
    if (amount > room.budget - roster.spent + 1e-9) return fail("Insufficient budget!");

    room.currentBid = amount;
    room.highestBidder = username;
    this.schedule(BID_WINDOW_MS, () => this.expire(), "expire"); // the clock restarts on every bid

    this.emit("bidUpdate", { amount, bidder: username, team, remainingMs: BID_WINDOW_MS });
    if (this.ai) this.ai.onBid({ bidder: username, team, amount });
    return { ok: true };
  }

  // ───────────────────────── pause / resume ─────────────────────────
  pause(auto = false) {
    if (this.paused || this.finished || this.phase === "idle") return false;
    this.paused = true;
    this.autoPaused = !!auto;
    this.room.paused = true;

    if (this.task) {
      this.frozen = { fn: this.task.fn, kind: this.task.kind, remaining: Math.max(0, this.task.due - this.clock.now()) };
      this.clearTask();
    }
    if (this.ai) this.ai.onPause();
    this.emit("auctionPaused", { remainingMs: this.remainingMs(), auto: !!auto });
    return true;
  }

  resume() {
    if (!this.paused || this.finished) return false;
    const wasAuto = this.autoPaused;
    this.paused = false;
    this.autoPaused = false;
    this.room.paused = false;

    if (this.frozen) {
      let remaining = this.frozen.remaining;
      // after a disconnect give people a fair moment to come back and bid
      if (wasAuto && this.frozen.kind === "expire") remaining = Math.max(remaining, RESUME_MIN_WINDOW_MS);
      const { fn, kind } = this.frozen;
      this.frozen = null;
      this.schedule(remaining, fn, kind);
    }
    if (this.ai) this.ai.onResume();
    this.emit("auctionResumed", { remainingMs: this.remainingMs() });
    return true;
  }

  // ───────────────────────── end ─────────────────────────
  finish(reason) {
    if (this.finished) return false;
    this.finished = true;
    this.clearTask();
    this.frozen = null;
    this.phase = "ended";
    const room = this.room;
    room.currentPlayer = null;
    room.currentBid = 0;
    room.highestBidder = null;
    room.paused = false;
    room.auctionState = { ...(room.auctionState || {}), started: false, ended: true, endReason: reason };
    if (this.ai) this.ai.shutdown();

    room.results = buildResults(room);
    this.emit("auctionEnded", { results: room.results });
    return true;
  }

  // stop all timers without ending the auction (room is being deleted)
  stop() {
    this.clearTask();
    this.frozen = null;
    this.finished = true;
    if (this.ai) this.ai.shutdown();
  }

  // ───────────────────────── state for (re)connecting clients ─────────────────────────
  progress() {
    const p = this.queue[this.idx];
    if (!p) return { progress: { index: this.idx, total: this.queue.length, role: null, position: 0, roleTotal: 0 } };
    let position = 0;
    let roleTotal = 0;
    this.queue.forEach((q, i) => {
      if (q.role !== p.role) return;
      roleTotal++;
      if (i <= this.idx) position++;
    });
    return { progress: { index: this.idx, total: this.queue.length, role: p.role, position, roleTotal } };
  }

  snapshot() {
    const room = this.room;
    return {
      phase: this.phase,
      paused: this.paused,
      autoPaused: this.autoPaused,
      remainingMs: this.remainingMs(),
      currentPlayer: room.currentPlayer || null,
      currentBid: room.currentBid || 0,
      highestBidder: room.highestBidder || null,
      highestBidderTeam: room.highestBidder ? room.teamAssignments[room.highestBidder] : null,
      eliminated: room.eliminated || {},
      ...this.progress(),
    };
  }
}

module.exports = { AuctionEngine, RULES, GROUP_OF, BID_WINDOW_MS };
