/* ==========================================================================
   Auction results: full-screen summary + downloadable PNG posters.

   window.AuctionResults.open(results, { username })   show (safe to call repeatedly)
   window.AuctionResults.reopen()                      show the last results again
   window.AuctionResults.close()

   The posters are drawn on a <canvas> by hand (no screenshot library), so they look
   the same on every device and work offline. The drawing code only needs
   { createCanvas, loadImage }, which is how it is also tested outside a browser.
   ========================================================================== */
(function (root) {
  "use strict";

  // ---------------------------------------------------------------- data
  const TEAM_INFO = {
    CSK: { name: "Chennai Super Kings", color: "#f9cd05" },
    MI: { name: "Mumbai Indians", color: "#1b6fd1" },
    RCB: { name: "Royal Challengers Bangalore", color: "#d1171b" },
    KKR: { name: "Kolkata Knight Riders", color: "#6b3fa0" },
    DC: { name: "Delhi Capitals", color: "#2a62c9" },
    SRH: { name: "Sunrisers Hyderabad", color: "#ff822a" },
    RR: { name: "Rajasthan Royals", color: "#ea1a85" },
    PK: { name: "Punjab Kings", color: "#d71920" },
    GT: { name: "Gujarat Titans", color: "#1f3a7a" },
    LSG: { name: "Lucknow Super Giants", color: "#00a3d7" },
  };
  // logos that are white/pale and need a coloured backdrop instead of white
  const LOGO_BG = { RR: "#ea1a85" };
  const ROLE_LABEL = { BAT: "BAT", "BAT WK": "WK", ALL: "ALL", FBOWL: "PACE", SPIN: "SPIN" };
  const ROLE_COLOR = { BAT: "#4aa3ff", WK: "#b58cff", ALL: "#34d399", PACE: "#ff8a65", SPIN: "#fbbf24" };
  const FONT = '"Inter", "Segoe UI", Roboto, Arial, sans-serif';

  const teamName = (c) => (TEAM_INFO[c] ? TEAM_INFO[c].name : c);
  const teamColor = (c) => (TEAM_INFO[c] ? TEAM_INFO[c].color : "#2a6fdb");
  const roleLabel = (r) => ROLE_LABEL[r] || r;
  const cr = (n) => "\u20B9" + Number(n || 0).toFixed(2) + " Cr";
  const crShort = (n) => "\u20B9" + Number(n || 0).toFixed(2);
  const rate = (n) => Number(n || 0).toFixed(1);
  const modeLabel = (m) => (m === "random" ? "Random ratings (\u00B11)" : "Default ratings");
  const initials = (s) =>
    String(s || "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0] || "").join("").toUpperCase();
  const esc = (s) =>
    String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fileSafe = (s) => String(s).replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "");
  const dateLabel = (iso) => {
    const d = iso ? new Date(iso) : new Date();
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  };

  // =====================================================================
  //  CANVAS POSTERS
  // =====================================================================
  function rr(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function fillRR(ctx, x, y, w, h, r, fill, stroke, lw) {
    rr(ctx, x, y, w, h, r);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.lineWidth = lw || 1; ctx.strokeStyle = stroke; ctx.stroke(); }
  }
  function fitText(ctx, str, maxW) {
    str = String(str == null ? "" : str);
    if (!maxW || ctx.measureText(str).width <= maxW) return str;
    while (str.length > 1 && ctx.measureText(str + "\u2026").width > maxW) str = str.slice(0, -1);
    return str + "\u2026";
  }
  function text(ctx, str, x, y, o) {
    o = o || {};
    ctx.font = `${o.weight || 400} ${o.size || 16}px ${FONT}`;
    ctx.fillStyle = o.color || "#eaf2ff";
    ctx.textAlign = o.align || "left";
    ctx.textBaseline = o.baseline || "alphabetic";
    if (o.spacing && "letterSpacing" in ctx) ctx.letterSpacing = o.spacing + "px";
    ctx.fillText(fitText(ctx, str, o.maxWidth), x, y);
    if (o.spacing && "letterSpacing" in ctx) ctx.letterSpacing = "0px";
  }
  function coverImage(ctx, img, x, y, w, h, topAlign) {
    const ir = img.width / img.height;
    const br = w / h;
    let sw, sh, sx, sy;
    if (ir > br) { sh = img.height; sw = sh * br; sx = (img.width - sw) / 2; sy = 0; }
    else { sw = img.width; sh = sw / br; sx = 0; sy = topAlign ? 0 : (img.height - sh) / 2; }
    ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
  }
  function containImage(ctx, img, x, y, w, h) {
    const s = Math.min(w / img.width, h / img.height);
    const dw = img.width * s, dh = img.height * s;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  }
  function circleBadge(ctx, cx, cy, r, fill, label, color, size) {
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fillStyle = fill; ctx.fill();
    if (label) text(ctx, label, cx, cy + 1, { size: size || r * 0.8, weight: 800, color: color || "#07121f", align: "center", baseline: "middle" });
  }
  function teamLogo(ctx, img, code, cx, cy, r) {
    ctx.save();
    circleBadge(ctx, cx, cy, r, LOGO_BG[code] || "#ffffff");
    if (img) { containImage(ctx, img, cx - r * 0.78, cy - r * 0.78, r * 1.56, r * 1.56); }
    else text(ctx, code, cx, cy + 1, { size: r * 0.6, weight: 800, color: teamColor(code), align: "center", baseline: "middle" });
    ctx.restore();
  }
  function playerPhoto(ctx, img, name, cx, cy, r, ring) {
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fillStyle = "rgba(255,255,255,0.12)"; ctx.fill();
    ctx.clip();
    if (img) coverImage(ctx, img, cx - r, cy - r, r * 2, r * 2, true);
    else text(ctx, initials(name), cx, cy + 1, { size: r * 0.72, weight: 700, color: "#9fb4d0", align: "center", baseline: "middle" });
    ctx.restore();
    if (ring) { ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.lineWidth = 2; ctx.strokeStyle = ring; ctx.stroke(); }
  }
  function background(ctx, w, h, tint) {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, "#0a1b33"); g.addColorStop(0.55, "#08152a"); g.addColorStop(1, "#050d1a");
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    let rg = ctx.createRadialGradient(w * 0.15, 0, 10, w * 0.15, 0, w * 0.75);
    rg.addColorStop(0, "rgba(20,100,200,0.55)"); rg.addColorStop(1, "rgba(20,100,200,0)");
    ctx.fillStyle = rg; ctx.fillRect(0, 0, w, h);
    rg = ctx.createRadialGradient(w, h * 0.04, 10, w, h * 0.04, w * 0.7);
    rg.addColorStop(0, (tint || "rgba(118,75,162,0.55)")); rg.addColorStop(1, "rgba(118,75,162,0)");
    ctx.fillStyle = rg; ctx.fillRect(0, 0, w, h);
  }
  function footer(ctx, w, y, results, extra) {
    ctx.fillStyle = "rgba(255,255,255,0.1)"; ctx.fillRect(48, y, w - 96, 1);
    text(ctx, "UAL AUCTION", 48, y + 40, { size: 15, weight: 800, color: "#ffd700", spacing: 3 });
    text(ctx, `${extra ? extra + "  \u2022  " : ""}Room ${results.roomCode}  \u2022  ${dateLabel(results.endedAt)}`, w - 48, y + 40, { size: 14, color: "#9fb4d0", align: "right" });
  }
  function headerBlock(ctx, w, results, title, subtitle) {
    text(ctx, "UAL AUCTION", 48, 62, { size: 16, weight: 800, color: "#ffd700", spacing: 4 });
    text(ctx, title, 48, 118, { size: 52, weight: 800, color: "#ffffff", maxWidth: w - 96 });
    text(ctx, subtitle, 48, 154, { size: 18, color: "#9fb4d0", maxWidth: w - 96 });
  }

  function makeLoader(env) {
    const cache = new Map();
    return (src) => {
      if (!src) return Promise.resolve(null);
      if (!cache.has(src)) cache.set(src, env.loadImage(src).catch(() => null));
      return cache.get(src);
    };
  }

  // ---- the full-summary poster -------------------------------------------------
  async function drawSummaryPoster(results, env, opts) {
    opts = opts || {};
    const load = makeLoader(env);
    const teams = results.teams || [];
    const top3 = teams.slice(0, 3);
    const W = 1200;

    const awardsList = awardCards(results);
    const awardRows = awardsList.length ? Math.ceil(awardsList.length / 3) : 0;

    const H0 = 190, podiumH = top3.length ? 450 : 0, tableHead = 70, rowH = 66;
    const tableH = tableHead + teams.length * rowH + 20;
    const awardsH = awardRows ? 60 + awardRows * 150 : 0;
    const H = H0 + podiumH + 40 + tableH + awardsH + 120;

    const canvas = env.createCanvas(W, H);
    const ctx = canvas.getContext("2d");
    background(ctx, W, H);

    // preload everything we draw
    const logos = {}, photos = {};
    await Promise.all([
      ...teams.map(async (t) => { logos[t.team] = await load(`/images/${t.team}.png`); }),
      ...awardsList.map(async (a) => { if (a.image) photos[a.image] = await load(a.image); }),
    ]);

    headerBlock(ctx, W, results, "Auction Results",
      `Room ${results.roomCode}  \u2022  \u20B9${results.budget} Cr purse  \u2022  ${modeLabel(results.ratingMode)}  \u2022  ${teams.length} teams`);

    // ---- podium
    let y = H0;
    if (top3.length) {
      const order = top3.length === 1 ? [top3[0]] : top3.length === 2 ? [top3[1], top3[0]] : [top3[1], top3[0], top3[2]];
      const colW = 330, gap = 36;
      const totalW = order.length * colW + (order.length - 1) * gap;
      let x0 = (W - totalW) / 2;
      const standH = { 1: 120, 2: 84, 3: 58 };
      const base = y + 400;
      order.forEach((t, i) => {
        const x = x0 + i * (colW + gap);
        const sh = standH[t.rank] || 50;
        const cardTop = base - sh - 250;
        const isFirst = t.rank === 1;
        const col = teamColor(t.team);
        fillRR(ctx, x, cardTop, colW, 250, 22, isFirst ? "rgba(255,215,0,0.14)" : "rgba(255,255,255,0.07)", isFirst ? "rgba(255,215,0,0.7)" : "rgba(255,255,255,0.16)", isFirst ? 2 : 1);
        teamLogo(ctx, logos[t.team], t.team, x + colW / 2, cardTop + 62, isFirst ? 46 : 40);
        text(ctx, teamName(t.team), x + colW / 2, cardTop + 134, { size: 19, weight: 700, align: "center", maxWidth: colW - 28 });
        text(ctx, t.owner + (t.isAI ? "  (AI)" : ""), x + colW / 2, cardTop + 158, { size: 14, color: "#9fb4d0", align: "center", maxWidth: colW - 28 });
        text(ctx, rate(t.totalRating), x + colW / 2, cardTop + 205, { size: 40, weight: 800, color: "#ffd700", align: "center" });
        text(ctx, "TOTAL RATING", x + colW / 2, cardTop + 228, { size: 11, weight: 700, color: "#9fb4d0", align: "center", spacing: 2 });
        const sg = ctx.createLinearGradient(0, base - sh, 0, base);
        if (t.rank === 1) { sg.addColorStop(0, "#f6c945"); sg.addColorStop(1, "#b8860b"); }
        else if (t.rank === 2) { sg.addColorStop(0, "#cfd8e3"); sg.addColorStop(1, "#7b8aa0"); }
        else { sg.addColorStop(0, "#d9a066"); sg.addColorStop(1, "#8a5a2b"); }
        fillRR(ctx, x, base - sh, colW, sh, 6, sg);
        text(ctx, String(t.rank), x + colW / 2, base - sh / 2 + 2, { size: 44, weight: 900, color: "rgba(20,14,0,0.8)", align: "center", baseline: "middle" });
        if (isFirst) {
          circleBadge(ctx, x + colW / 2, cardTop - 6, 18, "#ffd700", "\u2605", "#3b2a00", 22);
        }
        void col;
      });
      y += podiumH;
    }

    // ---- standings table
    y += 30;
    text(ctx, "FINAL STANDINGS", 48, y + 12, { size: 14, weight: 800, color: "#9fb4d0", spacing: 3 });
    if (teams[1] && teams[1].totalRating === teams[0].totalRating) text(ctx, "Tied on rating \u2014 purse left decides the order", W - 48, y + 12, { size: 13, color: "#9fb4d0", align: "right" });
    y += 30;
    const tx = 48, tw = W - 96;
    fillRR(ctx, tx, y, tw, tableHead - 14 + teams.length * rowH + 10, 20, "rgba(255,255,255,0.06)", "rgba(255,255,255,0.12)");
    const cols = { rank: tx + 30, team: tx + 70, rating: tx + 560, spent: tx + 680, purse: tx + 800, squad: tx + 830 };
    const heads = [["#", cols.rank, "center"], ["TEAM", cols.team, "left"], ["RATING", cols.rating, "right"], ["SPENT", cols.spent, "right"], ["PURSE LEFT", cols.purse, "right"], ["SQUAD", cols.squad, "left"]];
    heads.forEach(([h, x, a]) => text(ctx, h, x, y + 32, { size: 12, weight: 800, color: "#9fb4d0", align: a, spacing: 1.5 }));
    const maxRating = Math.max(1, ...teams.map((t) => t.totalRating));
    teams.forEach((t, i) => {
      const ry = y + 52 + i * rowH;
      const mine = opts.highlightTeam && t.team === opts.highlightTeam;
      if (mine) fillRR(ctx, tx + 8, ry, tw - 16, rowH - 6, 14, "rgba(255,215,0,0.12)", "rgba(255,215,0,0.7)", 1.5);
      else if (i % 2 === 0) fillRR(ctx, tx + 8, ry, tw - 16, rowH - 6, 14, "rgba(255,255,255,0.035)");
      const cy = ry + (rowH - 6) / 2;
      text(ctx, String(t.rank), cols.rank, cy + 1, { size: 20, weight: 800, color: t.rank === 1 ? "#ffd700" : "#eaf2ff", align: "center", baseline: "middle" });
      teamLogo(ctx, logos[t.team], t.team, cols.team + 18, cy, 19);
      text(ctx, teamName(t.team) + (mine ? "  \u2022 YOU" : ""), cols.team + 48, cy - 8, { size: 16, weight: 700, baseline: "middle", maxWidth: 400, color: mine ? "#ffd700" : "#eaf2ff" });
      text(ctx, t.owner + (t.isAI ? " (AI)" : "") + (t.eliminated ? `  \u2022  ELIMINATED in the ${t.eliminated.label} round` : t.complete ? "" : "  \u2022  incomplete squad"), cols.team + 48, cy + 12, { size: 12, color: t.complete && !t.eliminated ? "#9fb4d0" : "#ff8a8a", baseline: "middle", maxWidth: 400 });
      text(ctx, rate(t.totalRating), cols.rating, cy - 5, { size: 20, weight: 800, align: "right", baseline: "middle" });
      fillRR(ctx, cols.rating - 90, cy + 12, 90, 5, 3, "rgba(255,255,255,0.12)");
      fillRR(ctx, cols.rating - 90, cy + 12, Math.max(6, 90 * (t.totalRating / maxRating)), 5, 3, "#ffd700");
      text(ctx, crShort(t.spent), cols.spent, cy + 1, { size: 16, align: "right", baseline: "middle" });
      text(ctx, crShort(t.purseLeft), cols.purse, cy + 1, { size: 16, align: "right", baseline: "middle", color: "#7ee0b5" });
      const c = t.composition;
      text(ctx, `${t.count} players  \u2022  ${c.BAT}B ${c.WK}W ${c.ALL}A ${c.BOWL}Bo`, cols.squad, cy + 1, { size: 13, color: "#c9d8ee", baseline: "middle", maxWidth: 235 });
    });
    y += 52 + teams.length * rowH + 14;

    // ---- awards
    if (awardsList.length) {
      y += 30;
      text(ctx, "AWARDS & HIGHLIGHTS", 48, y, { size: 14, weight: 800, color: "#9fb4d0", spacing: 3 });
      y += 22;
      const cw = (W - 96 - 2 * 20) / 3;
      awardsList.forEach((a, i) => {
        const cx = 48 + (i % 3) * (cw + 20);
        const cy = y + Math.floor(i / 3) * 150;
        fillRR(ctx, cx, cy, cw, 130, 18, "rgba(255,255,255,0.07)", "rgba(255,255,255,0.14)");
        text(ctx, a.title.toUpperCase(), cx + 20, cy + 30, { size: 12, weight: 800, color: "#f3c74a", spacing: 1.5, maxWidth: cw - 40 });
        if (a.image !== undefined) playerPhoto(ctx, photos[a.image], a.name, cx + 50, cy + 82, 30, "rgba(255,255,255,0.35)");
        else teamLogo(ctx, logos[a.team], a.team, cx + 50, cy + 82, 30);
        text(ctx, a.name, cx + 94, cy + 70, { size: 18, weight: 700, maxWidth: cw - 112 });
        text(ctx, a.subShort || a.sub, cx + 94, cy + 92, { size: 13, color: "#9fb4d0", maxWidth: cw - 112 });
        text(ctx, a.value, cx + 94, cy + 118, { size: 20, weight: 800, color: "#ffffff", maxWidth: cw - 112 });
      });
      y += awardRows * 150;
    }

    footer(ctx, W, H - 70, results, `${results.stats.totalSold} players sold  \u2022  \u20B9${Number(results.stats.totalSpent).toFixed(1)} Cr spent`);
    return canvas;
  }

  // ---- one team's card -------------------------------------------------------------
  async function drawTeamPoster(team, results, env, opts) {
    opts = opts || {};
    const load = makeLoader(env);
    const W = 1080;
    const rowH = 92;
    const players = team.players || [];
    const H = 520 + Math.max(players.length, 1) * rowH + 120;
    const canvas = env.createCanvas(W, H);
    const ctx = canvas.getContext("2d");
    const col = teamColor(team.team);

    background(ctx, W, H, hexA(col, 0.5));
    const logo = await load(`/images/${team.team}.png`);
    const photos = await Promise.all(players.map((p) => load(p.image)));

    // header
    text(ctx, "UAL AUCTION  \u2022  TEAM CARD", 48, 62, { size: 16, weight: 800, color: "#ffd700", spacing: 4 });
    teamLogo(ctx, logo, team.team, 118, 190, 62);
    text(ctx, teamName(team.team), 208, 176, { size: 44, weight: 800, maxWidth: W - 208 - 190 });
    text(ctx, `Owner: ${team.owner}${team.isAI ? " (AI)" : ""}${opts.isMine ? "  \u2022  YOU" : ""}`, 208, 214, { size: 20, color: "#9fb4d0", maxWidth: W - 208 - 190 });
    // rank badge
    fillRR(ctx, W - 48 - 130, 120, 130, 100, 22, team.rank === 1 && !team.eliminated ? "#f0b429" : team.eliminated ? "rgba(255,107,107,0.14)" : "rgba(255,255,255,0.1)", team.rank === 1 && !team.eliminated ? null : team.eliminated ? "rgba(255,107,107,0.6)" : "rgba(255,255,255,0.25)");
    text(ctx, "RANK", W - 48 - 65, 148, { size: 12, weight: 800, align: "center", color: team.rank === 1 ? "#3b2a00" : "#9fb4d0", spacing: 2 });
    text(ctx, `#${team.rank}`, W - 48 - 65, 196, { size: 44, weight: 900, align: "center", color: team.rank === 1 && !team.eliminated ? "#1b1405" : team.eliminated ? "#ff8a8a" : "#ffffff" });
    text(ctx, `of ${results.teams.length}`, W - 48 - 65, 216, { size: 13, align: "center", color: team.rank === 1 ? "#3b2a00" : "#9fb4d0" });

    // stat tiles
    const tiles = [
      ["TOTAL RATING", rate(team.totalRating), "#ffd700"],
      ["SPENT", cr(team.spent), "#ffffff"],
      ["PURSE LEFT", cr(team.purseLeft), "#7ee0b5"],
      ["AVG PRICE", cr(team.avgPrice), "#ffffff"],
    ];
    const tw = (W - 96 - 3 * 16) / 4;
    tiles.forEach(([label, val, c], i) => {
      const x = 48 + i * (tw + 16);
      fillRR(ctx, x, 270, tw, 104, 18, "rgba(255,255,255,0.07)", "rgba(255,255,255,0.14)");
      text(ctx, label, x + 18, 304, { size: 12, weight: 800, color: "#9fb4d0", spacing: 1.5 });
      text(ctx, val, x + 18, 348, { size: 28, weight: 800, color: c, maxWidth: tw - 30 });
    });

    // composition chips
    const comp = team.composition;
    const chips = [["BAT", comp.BAT, "#4aa3ff"], ["WK", comp.WK, "#b58cff"], ["ALL", comp.ALL, "#34d399"], ["BOWL", comp.BOWL, "#ff8a65"]];
    let cx = 48;
    chips.forEach(([l, n, c]) => {
      fillRR(ctx, cx, 396, 150, 44, 22, hexA(c, 0.18), hexA(c, 0.7));
      text(ctx, `${l}  ${n}`, cx + 75, 419, { size: 18, weight: 800, color: c, align: "center", baseline: "middle" });
      cx += 166;
    });
    text(ctx, team.eliminated ? `Eliminated \u2022 ${team.eliminated.label} round (${team.eliminated.had}/${team.eliminated.need})` : team.complete ? (team.valid ? "Complete squad" : "11 players, role rules not met") : `Incomplete squad (${team.count}/11)`, W - 48, 419, { size: 15, weight: 700, color: team.valid && !team.eliminated ? "#7ee0b5" : "#ff8a8a", align: "right", baseline: "middle" });

    // players
    text(ctx, "SQUAD", 48, 484, { size: 14, weight: 800, color: "#9fb4d0", spacing: 3 });
    let y = 504;
    if (!players.length) text(ctx, "No players bought", W / 2, y + 40, { size: 20, color: "#9fb4d0", align: "center" });
    players.forEach((p, i) => {
      const ry = y + i * rowH;
      fillRR(ctx, 48, ry, W - 96, rowH - 10, 18, "rgba(255,255,255,0.06)", "rgba(255,255,255,0.12)");
      const cy = ry + (rowH - 10) / 2;
      playerPhoto(ctx, photos[i], p.name, 48 + 50, cy, 30, "rgba(255,255,255,0.3)");
      text(ctx, p.name, 48 + 96, cy - 10, { size: 22, weight: 700, baseline: "middle", maxWidth: 400 });
      const rl = roleLabel(p.role);
      fillRR(ctx, 48 + 96, cy + 8, 62, 24, 8, ROLE_COLOR[rl] || "#8aa");
      text(ctx, rl, 48 + 96 + 31, cy + 21, { size: 13, weight: 800, color: "#07121f", align: "center", baseline: "middle" });
      text(ctx, `base ${crShort(p.basePrice)}`, 48 + 96 + 76, cy + 21, { size: 13, color: "#9fb4d0", baseline: "middle" });
      text(ctx, rate(p.rating), W - 48 - 250, cy - 6, { size: 28, weight: 800, align: "right", baseline: "middle" });
      text(ctx, "RATING", W - 48 - 250, cy + 18, { size: 10, weight: 700, color: "#9fb4d0", align: "right", spacing: 1.5 });
      text(ctx, crShort(p.price) + " Cr", W - 48 - 28, cy - 6, { size: 26, weight: 800, color: "#ffd700", align: "right", baseline: "middle" });
      text(ctx, "PRICE", W - 48 - 28, cy + 18, { size: 10, weight: 700, color: "#9fb4d0", align: "right", spacing: 1.5 });
    });

    footer(ctx, W, H - 70, results, null);
    return canvas;
  }

  function hexA(hex, a) {
    const h = hex.replace("#", "");
    const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  // awards as flat cards (used by both the screen and the poster)
  function awardCards(R) {
    const A = R.awards || {};
    const out = [];
    if (A.mostExpensive) out.push({ id: "expensive", icon: "\uD83D\uDCB0", title: "Most expensive buy", name: A.mostExpensive.name, sub: `${teamName(A.mostExpensive.team)} \u2022 ${roleLabel(A.mostExpensive.role)}`, subShort: `${A.mostExpensive.team} \u2022 ${roleLabel(A.mostExpensive.role)}`, value: cr(A.mostExpensive.price), image: A.mostExpensive.image || null, team: A.mostExpensive.team });
    if (A.topRated) out.push({ id: "toprated", icon: "\u2B50", title: "Top rated player", name: A.topRated.name, sub: `${teamName(A.topRated.team)} \u2022 bought for ${cr(A.topRated.price)}`, subShort: `${A.topRated.team} \u2022 bought for ${cr(A.topRated.price)}`, value: `Rating ${rate(A.topRated.rating)}`, image: A.topRated.image || null, team: A.topRated.team });
    if (A.bestValue) out.push({ id: "value", icon: "\uD83C\uDFAF", title: "Best value buy", name: A.bestValue.name, sub: `${teamName(A.bestValue.team)} \u2022 rated ${rate(A.bestValue.rating)}`, subShort: `${A.bestValue.team} \u2022 rated ${rate(A.bestValue.rating)}`, value: `Only ${cr(A.bestValue.price)}`, image: A.bestValue.image || null, team: A.bestValue.team });
    if (A.biggestWar) out.push({ id: "war", icon: "\uD83D\uDD25", title: "Hottest bidding war", name: A.biggestWar.name, sub: `${teamName(A.biggestWar.team)} \u2022 base ${cr(A.biggestWar.basePrice)}`, subShort: `${A.biggestWar.team} \u2022 base ${cr(A.biggestWar.basePrice)}`, value: `${A.biggestWar.multiple}\u00D7 base price`, image: A.biggestWar.image || null, team: A.biggestWar.team });
    if (A.smartestSpender) out.push({ id: "smart", icon: "\uD83E\uDDE0", title: "Smartest spender", name: teamName(A.smartestSpender.team), sub: `${A.smartestSpender.owner}${A.smartestSpender.isAI ? " (AI)" : ""} \u2022 ${rate(A.smartestSpender.totalRating)} rating`, value: `${A.smartestSpender.ratingPerCr} rating / Cr`, team: A.smartestSpender.team });
    return out;
  }

  // =====================================================================
  //  BROWSER ENVIRONMENT
  // =====================================================================
  const browserEnv = {
    createCanvas: (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; },
    loadImage: (src) => new Promise((res) => {
      const img = new Image();
      const t = setTimeout(() => res(null), 8000);
      img.onload = () => { clearTimeout(t); res(img); };
      img.onerror = () => { clearTimeout(t); res(null); };
      img.src = src;
    }),
  };

  function canvasToBlob(canvas) {
    return new Promise((res) => canvas.toBlob((b) => res(b), "image/png"));
  }
  async function saveCanvas(canvas, filename) {
    const blob = await canvasToBlob(canvas);
    if (!blob) throw new Error("Could not create image");
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return blob;
  }

  // =====================================================================
  //  SCREEN
  // =====================================================================
  const state = { results: null, ctx: {}, tab: "overview", squad: null, open: false, built: false, lastFocus: null };
  let el = null;

  const myTeam = () => (state.results && state.ctx.username ? state.results.teams.find((t) => t.owner === state.ctx.username) : null);

  function logoHtml(code, size) {
    return `<span class="ar-logo ${size || ""}" data-team="${esc(code)}" data-initials="${esc(code)}"><img src="/images/${esc(code)}.png" alt="${esc(teamName(code))} logo" loading="lazy"></span>`;
  }
  function avatarHtml(p, size) {
    const img = p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy">` : "";
    return `<span class="ar-avatar ${size || ""}" data-initials="${esc(initials(p.name))}">${img}</span>`;
  }
  function ownerHtml(t) {
    return `${esc(t.owner)}${t.isAI ? '<span class="ar-tag ai">AI</span>' : ""}${t.owner === state.ctx.username ? '<span class="ar-tag you">YOU</span>' : ""}${t.eliminated ? '<span class="ar-tag out">OUT</span>' : ""}`;
  }
  function roleHtml(role) { const l = roleLabel(role); return `<span class="ar-role ${l}">${esc(l)}</span>`; }

  function overviewHtml() {
    const R = state.results, teams = R.teams, champ = teams[0];
    if (!champ) return '<div class="ar-empty">No teams took part in this auction.</div>';
    const top3 = teams.slice(0, 3);
    const order = top3.length === 1 ? [top3[0]] : top3.length === 2 ? [top3[1], top3[0]] : [top3[1], top3[0], top3[2]];
    const cls = { 1: "first", 2: "second", 3: "third" };
    const confetti = Array.from({ length: 44 }, () => {
      const colors = ["#ffd700", "#ff6b6b", "#4aa3ff", "#34d399", "#b58cff", "#ffffff"];
      return `<i style="left:${(Math.random() * 100).toFixed(1)}%;background:${colors[Math.floor(Math.random() * colors.length)]};animation-delay:${(Math.random() * 1.6).toFixed(2)}s;transform:rotate(${Math.floor(Math.random() * 360)}deg)"></i>`;
    }).join("");

    const me = myTeam();
    let you = "";
    if (me && me.eliminated) {
      you = `<div class="ar-you"><div class="ar-you-rank">\u2715</div><div><h3>Your team was eliminated in the ${esc(me.eliminated.label)} round</h3><p>${esc(me.eliminated.reason)}. You finished with ${me.count} players and ${rate(me.totalRating)} rating.</p></div></div>`;
    } else if (me) {
      const gap = champ.totalRating - me.totalRating;
      const msg = me.rank === 1
        ? `You won the auction${teams[1] ? ` by ${rate(me.totalRating - teams[1].totalRating)} rating points` : ""}. Brilliant bidding!`
        : `${rate(gap)} rating points behind the champion \u2022 ${me.count} players \u2022 ${cr(me.purseLeft)} left`;
      you = `<div class="ar-you"><div class="ar-you-rank">#${me.rank}</div><div><h3>${me.rank === 1 ? "\uD83C\uDF89 You are the champion!" : `You finished ${me.rank}${ord(me.rank)} of ${teams.length}`}</h3><p>${esc(msg)}</p></div></div>`;
    } else if (R.hostName && state.ctx.username === R.hostName) {
      you = `<div class="ar-you"><div class="ar-you-rank">\uD83C\uDF99\uFE0F</div><div><h3>You hosted this auction</h3><p>${teams.length} teams \u2022 ${R.stats.totalSold} players sold \u2022 ${cr(R.stats.totalSpent)} spent in total</p></div></div>`;
    }

    const awards = awardCards(R).map((a) => `
      <div class="ar-award">
        <div class="ar-award-head"><span>${a.icon}</span>${esc(a.title)}</div>
        <div class="ar-award-body">
          ${a.image !== undefined ? avatarHtml({ name: a.name, image: a.image }, "lg") : logoHtml(a.team, "md")}
          <div class="ar-award-main"><div class="ar-award-name">${esc(a.name)}</div><div class="ar-award-sub">${esc(a.sub)}</div><div class="ar-award-value">${esc(a.value)}</div></div>
        </div>
      </div>`).join("");

    const S = R.stats;
    const stats = [
      [S.totalSold, "Players sold"], [cr(S.totalSpent), "Total spent"], [cr(S.avgPrice), "Average price"],
      [rate(S.avgRating), "Average rating"], [`${S.completeTeams}/${S.teamCount}`, "Complete squads"],
    ].map(([v, l]) => `<div class="ar-stat"><b>${esc(v)}</b><span>${l}</span></div>`).join("");

    const buys = R.topBuys.map((p, i) => `
      <div class="ar-row"><span class="ar-idx">${i + 1}</span>${avatarHtml(p)}
        <div class="ar-grow"><b>${esc(p.name)}</b><small>${roleHtml(p.role)} &nbsp;${esc(teamName(p.team))} \u2022 rating ${rate(p.rating)}</small></div>
        <span class="ar-price">${cr(p.price)}</span></div>`).join("");

    return `
      <section class="ar-hero">
        <div class="ar-confetti" aria-hidden="true">${champ.eliminated ? "" : confetti}</div>
        <span class="ar-hero-label">${champ.eliminated ? "NO TEAM SURVIVED \u2022 HIGHEST RATING" : "\uD83C\uDFC6 CHAMPION"}</span>
        <h1>${esc(teamName(champ.team))}</h1>
        <p>${esc(champ.owner)}${champ.isAI ? " (AI)" : ""} \u2022 ${rate(champ.totalRating)} total rating \u2022 ${cr(champ.purseLeft)} purse left${teams[1] && teams[1].totalRating === champ.totalRating ? " \u2022 won the tie-break on purse" : ""}</p>
        <div class="ar-podium">
          ${order.map((t) => `
            <div class="ar-pod ${cls[t.rank] || ""}">
              <div class="ar-pod-card">${logoHtml(t.team, t.rank === 1 ? "lg" : "md")}
                <div class="ar-pod-name">${esc(teamName(t.team))}</div>
                <div class="ar-pod-owner">${ownerHtml(t)}</div>
                <div class="ar-pod-rating">${rate(t.totalRating)}<small>TOTAL RATING</small></div></div>
              <div class="ar-pod-stand">${t.rank}</div>
            </div>`).join("")}
        </div>
      </section>
      ${you}
      ${awards ? `<h4 class="ar-section-title">Awards &amp; highlights</h4><div class="ar-awards">${awards}</div>` : ""}
      <h4 class="ar-section-title">Auction at a glance</h4><div class="ar-stats">${stats}</div>
      ${buys ? `<h4 class="ar-section-title">Top 10 buys</h4><div class="ar-list">${buys}</div>` : ""}`;
  }
  function ord(n) { const s = ["th", "st", "nd", "rd"], v = n % 100; return s[(v - 20) % 10] || s[v] || s[0]; }

  function standingsHtml() {
    const R = state.results;
    const max = Math.max(1, ...R.teams.map((t) => t.totalRating));
    const rows = R.teams.map((t) => {
      const c = t.composition;
      return `<tr class="${t.owner === state.ctx.username ? "mine" : ""} ${t.rank === 1 ? "champ" : ""}">
        <td>${t.rank}</td>
        <td><div class="ar-teamcell">${logoHtml(t.team)}<div><b>${esc(teamName(t.team))}</b><small>${ownerHtml(t)}</small></div></div></td>
        <td class="num"><b>${rate(t.totalRating)}</b><div class="ar-bar"><i style="width:${(100 * t.totalRating / max).toFixed(1)}%"></i></div></td>
        <td class="num">${cr(t.spent)}</td><td class="num">${cr(t.purseLeft)}</td><td class="num">${cr(t.avgPrice)}</td>
        <td><div class="ar-chips"><span class="ar-chip">BAT ${c.BAT}</span><span class="ar-chip">WK ${c.WK}</span><span class="ar-chip">ALL ${c.ALL}</span><span class="ar-chip">BOWL ${c.BOWL}</span></div></td>
        <td class="ar-status ${t.valid && !t.eliminated ? "ok" : "warn"}">${t.eliminated ? `\u2715 Out \u2022 ${esc(t.eliminated.label)} round (${t.eliminated.had}/${t.eliminated.need})` : t.valid ? "\u2713 Complete" : t.complete ? "Roles missing" : `Incomplete ${t.count}/11`}</td></tr>`;
    }).join("");
    return `<div class="ar-table-wrap"><table class="ar-table"><thead><tr><th>#</th><th>Team</th><th class="num">Rating</th><th class="num">Spent</th><th class="num">Purse left</th><th class="num">Avg price</th><th>Squad mix</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function squadsHtml() {
    const R = state.results;
    const t = R.teams.find((x) => x.team === state.squad) || R.teams[0];
    if (!t) return '<div class="ar-empty">No teams.</div>';
    const pills = R.teams.map((x) => `<button class="ar-pill ${x.team === t.team ? "active" : ""}" data-act="squad" data-team="${esc(x.team)}">${logoHtml(x.team, "sm")}${esc(x.team)} <small>#${x.rank}</small></button>`).join("");
    const rows = t.players.map((p) => `
      <div class="ar-player">${avatarHtml(p)}
        <div><b>${esc(p.name)}</b><small>${roleHtml(p.role)} &nbsp;base ${cr(p.basePrice)}${p.basePrice > 0 && p.price > p.basePrice ? ` \u2022 ${(p.price / p.basePrice).toFixed(1)}\u00D7` : ""}</small></div>
        <div class="ar-rate">${rate(p.rating)}</div>
        <div class="ar-cost"><b>${cr(p.price)}</b></div></div>`).join("");
    return `
      <div class="ar-pills">${pills}</div>
      <div class="ar-card" style="margin-top:12px">
        <div class="ar-squad-head">${logoHtml(t.team, "lg")}
          <div class="ar-grow"><h3>${esc(teamName(t.team))}</h3><p>${ownerHtml(t)} \u2022 Rank #${t.rank} of ${R.teams.length} \u2022 ${rate(t.totalRating)} rating \u2022 ${cr(t.spent)} spent \u2022 ${cr(t.purseLeft)} left${t.eliminated ? ` \u2022 <span style="color:#ff8a8a">Eliminated: ${esc(t.eliminated.reason)}</span>` : ""}</p></div>
          <button class="ar-btn ar-btn-gold" data-act="dl-team" data-team="${esc(t.team)}">\u2B07 Download team card</button>
        </div>
        <div class="ar-players">${rows || '<div class="ar-empty">No players bought.</div>'}</div>
      </div>`;
  }

  function build() {
    if (el) return;
    el = document.createElement("div");
    el.id = "arOverlay";
    el.className = "ar-overlay";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", "Auction results");
    el.innerHTML = `
      <header class="ar-topbar">
        <div class="ar-title"><span class="ar-trophy">\uD83C\uDFC6</span><div><h2>Auction Results</h2><p id="arSubtitle"></p></div></div>
        <div class="ar-actions">
          <button class="ar-btn ar-btn-gold" data-act="dl-summary">\u2B07 Download summary</button>
          <button class="ar-btn" data-act="dl-mine" id="arMineBtn" style="display:none">\u2B07 My team</button>
          <button class="ar-btn" data-act="share" id="arShareBtn" style="display:none">Share</button>
          <button class="ar-btn" data-act="lobby">Back to lobby</button>
          <button class="ar-icon-btn" data-act="close" aria-label="Close results">\u2715</button>
        </div>
      </header>
      <nav class="ar-tabs" role="tablist">
        <button class="ar-tab active" role="tab" data-act="tab" data-tab="overview">Overview</button>
        <button class="ar-tab" role="tab" data-act="tab" data-tab="standings">Standings</button>
        <button class="ar-tab" role="tab" data-act="tab" data-tab="squads">Squads</button>
      </nav>
      <main class="ar-body">
        <section class="ar-panel active" id="arPanel-overview"></section>
        <section class="ar-panel" id="arPanel-standings"></section>
        <section class="ar-panel" id="arPanel-squads"></section>
      </main>`;
    document.body.appendChild(el);

    el.addEventListener("click", onClick);
    // team logos / player photos that fail to load fall back to initials
    el.addEventListener("error", (e) => { if (e.target && e.target.tagName === "IMG") e.target.remove(); }, true);
    document.addEventListener("keydown", (e) => {
      if (!state.open) return;
      if (e.key === "Escape") close();
    });
  }

  function render() {
    const R = state.results;
    if (!R || !el) return;
    el.querySelector("#arSubtitle").textContent =
      `Room ${R.roomCode} \u2022 \u20B9${R.budget} Cr purse \u2022 ${modeLabel(R.ratingMode)} \u2022 ${R.teams.length} teams`;
    const mine = myTeam();
    el.querySelector("#arMineBtn").style.display = mine ? "" : "none";
    el.querySelector("#arShareBtn").style.display = typeof navigator !== "undefined" && navigator.canShare ? "" : "none";
    if (!state.squad) state.squad = (mine || R.teams[0] || {}).team;
    el.querySelector("#arPanel-overview").innerHTML = overviewHtml();
    el.querySelector("#arPanel-standings").innerHTML = standingsHtml();
    el.querySelector("#arPanel-squads").innerHTML = squadsHtml();
    setTab(state.tab);
  }

  function setTab(tab) {
    state.tab = tab;
    el.querySelectorAll(".ar-tab").forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    el.querySelectorAll(".ar-panel").forEach((p) => p.classList.toggle("active", p.id === "arPanel-" + tab));
    el.querySelector(".ar-body").scrollTop = 0;
  }

  async function withBusy(btn, label, fn) {
    if (!btn || btn.disabled) return;
    const old = btn.textContent;
    btn.disabled = true; btn.textContent = label;
    try { await fn(); }
    catch (e) { console.error("Image export failed:", e); alert("Sorry, the image could not be created."); }
    finally { btn.disabled = false; btn.textContent = old; }
  }
  async function fontsReady() { try { if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1500))]); } catch (e) {} }

  async function downloadSummary(btn) {
    await withBusy(btn, "Preparing\u2026", async () => {
      await fontsReady();
      const me = myTeam();
      const canvas = await drawSummaryPoster(state.results, browserEnv, { highlightTeam: me && me.team });
      await saveCanvas(canvas, `UAL-Auction-${fileSafe(state.results.roomCode)}-summary.png`);
    });
  }
  async function downloadTeam(code, btn) {
    const t = state.results.teams.find((x) => x.team === code);
    if (!t) return;
    await withBusy(btn, "Preparing\u2026", async () => {
      await fontsReady();
      const canvas = await drawTeamPoster(t, state.results, browserEnv, { isMine: t.owner === state.ctx.username });
      await saveCanvas(canvas, `UAL-Auction-${fileSafe(state.results.roomCode)}-${fileSafe(t.team)}.png`);
    });
  }
  async function shareSummary(btn) {
    await withBusy(btn, "Preparing\u2026", async () => {
      await fontsReady();
      const me = myTeam();
      const canvas = await drawSummaryPoster(state.results, browserEnv, { highlightTeam: me && me.team });
      const blob = await canvasToBlob(canvas);
      const file = new File([blob], `UAL-Auction-${state.results.roomCode}.png`, { type: "image/png" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: "UAL Auction results" });
      else await saveCanvas(canvas, file.name);
    });
  }

  function onClick(e) {
    const t = e.target.closest("[data-act]");
    if (!t) return;
    const act = t.dataset.act;
    if (act === "close") close();
    else if (act === "tab") setTab(t.dataset.tab);
    else if (act === "squad") { state.squad = t.dataset.team; el.querySelector("#arPanel-squads").innerHTML = squadsHtml(); }
    else if (act === "dl-summary") downloadSummary(t);
    else if (act === "dl-mine") { const m = myTeam(); if (m) downloadTeam(m.team, t); }
    else if (act === "dl-team") downloadTeam(t.dataset.team, t);
    else if (act === "share") shareSummary(t);
    else if (act === "lobby") window.location.href = "/lobby.html";
  }

  function open(results, ctx) {
    if (results) state.results = results;
    if (ctx) state.ctx = Object.assign({}, state.ctx, ctx);
    if (!state.results) return;
    build();
    render();
    if (state.open) return; // already showing: never stack a second layer
    state.open = true;
    state.lastFocus = document.activeElement;
    el.classList.add("open");
    document.documentElement.style.overflow = "hidden";
    const closeBtn = el.querySelector('[data-act="close"]');
    if (closeBtn) closeBtn.focus({ preventScroll: true });
    const fab = document.getElementById("viewResultsBtn");
    if (fab) fab.classList.remove("show");
  }
  function close() {
    if (!el || !state.open) return;
    state.open = false;
    el.classList.remove("open");
    document.documentElement.style.overflow = "";
    const fab = document.getElementById("viewResultsBtn");
    if (fab) fab.classList.add("show");
    if (state.lastFocus && state.lastFocus.focus) { try { state.lastFocus.focus({ preventScroll: true }); } catch (e) {} }
  }
  function reopen() { open(); }

  const api = {
    open, close, reopen,
    isOpen: () => state.open,
    hasResults: () => !!state.results,
    _render: { drawSummaryPoster, drawTeamPoster, awardCards },
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AuctionResults = api;
})(typeof window !== "undefined" ? window : globalThis);
