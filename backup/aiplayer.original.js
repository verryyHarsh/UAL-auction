// aiplayer.js
const MANDATORY_REQUIREMENTS = {
  BAT: 3,
  'BAT WK': 1,
  ALL: 1,
  FBOWL: 2,
  SPIN: 2
};

const BUDGET = 50;

class AuctionPlannerAI {
  constructor(teamName, owner, budget, behavior = "balanced") {
    this.teamName = teamName;
    this.owner = owner;
    this.budget = budget;
    this.behavior = behavior; // balanced, aggressive, conservative
    this.players = [];
    this.teamCombination = {
      BAT: 0,
      'BAT WK': 0,
      ALL: 0,
      FBOWL: 0,
      SPIN: 0,
    };
    this.rolePreferences = {};
    this.scarcityFactor = {
      'BAT': 1.0,
      'BAT WK': 1.2,
      'ALL': 1.5,
      'FBOWL': 1.3,
      'SPIN': 1.4,
    };
    this.biddingHistory = [];
    this.currentMaxBid = 0;
    this.initRolePreferences();
  }

  initRolePreferences() {
    // Initialize role preferences based on behavior
    const basePreferences = {
      'BAT': 0.7,
      'BAT WK': 0.8,
      'ALL': 0.9,
      'FBOWL': 0.6,
      'SPIN': 0.65
    };

    // Adjust based on behavior
    const behaviorMultipliers = {
      'balanced': 1.0,
      'aggressive': 1.3,
      'conservative': 0.7
    };

    const multiplier = behaviorMultipliers[this.behavior] || 1.0;
    
    Object.keys(basePreferences).forEach(role => {
      this.rolePreferences[role] = basePreferences[role] * multiplier;
    });
  }

  updateTeamCombination() {
    // Reset counts
    this.teamCombination = {
      BAT: 0,
      'BAT WK': 0,
      ALL: 0,
      FBOWL: 0,
      SPIN: 0,
    };

    // Count players by role
    this.players.forEach(player => {
      const role = player.role;
      if (this.teamCombination.hasOwnProperty(role)) {
        this.teamCombination[role]++;
      }
    });
  }

  addPlayer(player, price) {
    this.players.push({
      ...player,
      price: price
    });
    this.updateTeamCombination();
  }

  calculateRoleNeed(role) {
    const current = this.teamCombination[role] || 0;
    const mandatory = MANDATORY_REQUIREMENTS[role] || 0;
    
    if (current < mandatory) {
      return 1.0; // High need for mandatory slots
    }
    
    // Check if we can have extras (max 2 extra per role)
    const maxAllowed = mandatory + 2;
    if (current < maxAllowed) {
      return 0.5; // Medium need for extra slots
    }
    
    return 0.0; // No need, at max capacity
  }

  calculatePlayerValue(player) {
    const role = player.role;
    const rating = parseFloat(player.rating) || 0;
    const basePrice = parseFloat(player.basePrice) || 0;
    
    // Calculate role need
    const roleNeed = this.calculateRoleNeed(role);
    
    // Calculate scarcity factor
    const scarcity = this.scarcityFactor[role] || 1.0;
    
    // Calculate role preference
    const rolePreference = this.rolePreferences[role] || 0.5;
    
    // Calculate value (higher is better)
    let value = rating * roleNeed * scarcity * rolePreference;
    
    // Adjust based on base price (lower base price = better value)
    const priceFactor = Math.max(0.1, 1 - (basePrice / 20));
    value *= priceFactor;
    
    return value;
  }

  calculatePlayerMaxBid(player) {
    const value = this.calculatePlayerValue(player);
    const basePrice = parseFloat(player.basePrice) || 0;
    const totalSpent = this.getTotalSpent();
    const remainingBudget = this.budget - totalSpent;
    
    // Base max bid calculation
    let maxBid = basePrice * value;
    
    // Apply behavior multiplier
    const behaviorMultipliers = {
      'balanced': 1.2,
      'aggressive': 1.8,
      'conservative': 0.8
    };
    
    const multiplier = behaviorMultipliers[this.behavior] || 1.0;
    maxBid *= multiplier;
    
    // Cap at remaining budget
    maxBid = Math.min(maxBid, remainingBudget * 0.9);
    
    // Ensure minimum bid is at least base price
    maxBid = Math.max(maxBid, basePrice);
    
    return parseFloat(maxBid.toFixed(2));
  }

  getTotalSpent() {
    return this.players.reduce((total, player) => total + (parseFloat(player.price) || 0), 0);
  }

  getRemainingBudget() {
    return this.budget - this.getTotalSpent();
  }

  shouldBid(player, currentBid) {
    // Check if team is complete
    if (this.players.length >= 11) {
      return { shouldBid: false, reason: "Team complete" };
    }
    
    // Check if we can afford it
    const maxBid = this.calculatePlayerMaxBid(player);
    if (currentBid >= maxBid) {
      return { shouldBid: false, reason: "Exceeds max bid" };
    }
    
    // Check role requirements
    const role = player.role;
    const currentCount = this.teamCombination[role] || 0;
    const mandatory = MANDATORY_REQUIREMENTS[role] || 0;
    
    // If we already have max players for this role (mandatory + 2), don't bid
    if (currentCount >= mandatory + 2) {
      return { shouldBid: false, reason: "Role capacity full" };
    }
    
    // Check if we need to save budget for other mandatory roles
    const remainingMandatory = this.calculateRemainingMandatory();
    const budgetPerMandatory = this.getRemainingBudget() / Math.max(1, remainingMandatory);
    
    if (currentBid > budgetPerMandatory * 1.5) {
      return { shouldBid: false, reason: "Need budget for other roles" };
    }
    
    // Calculate bid amount (slightly above current bid)
    const nextBid = this.calculateNextBidAmount(currentBid, player.basePrice);
    
    return {
      shouldBid: true,
      maxBid: maxBid,
      nextBid: nextBid,
      reason: "Good value for role"
    };
  }

  calculateRemainingMandatory() {
    let remaining = 0;
    Object.keys(MANDATORY_REQUIREMENTS).forEach(role => {
      const current = this.teamCombination[role] || 0;
      const mandatory = MANDATORY_REQUIREMENTS[role] || 0;
      if (current < mandatory) {
        remaining += (mandatory - current);
      }
    });
    return remaining;
  }

  calculateNextBidAmount(currentBid, basePrice) {
    if (currentBid === 0) return parseFloat(basePrice);
    if (currentBid < 1) return parseFloat((currentBid + 0.05).toFixed(2));
    if (currentBid < 2) return parseFloat((currentBid + 0.1).toFixed(2));
    if (currentBid < 5) return parseFloat((currentBid + 0.2).toFixed(2));
    if (currentBid < 10) return parseFloat((currentBid + 0.5).toFixed(2));
    return currentBid + 1;
  }

  makeBidDecision(player, currentBid, timeLeft) {
    const decision = this.shouldBid(player, currentBid);
    
    if (!decision.shouldBid) {
      return null;
    }
    
    // Add some randomness based on behavior
    const randomness = {
      'balanced': 0.7,
      'aggressive': 0.9,
      'conservative': 0.5
    };
    
    const randomFactor = randomness[this.behavior] || 0.7;
    
    // Decide whether to bid now or wait
    const shouldBidNow = Math.random() < randomFactor || timeLeft < 3;
    
    if (shouldBidNow) {
      return {
        bid: decision.nextBid,
        maxBid: decision.maxBid,
        reason: decision.reason
      };
    }
    
    return null;
  }
}

class AuctionPlannerAIManager {
  constructor() {
    this.aiPlayers = {};
    this.aiCount = 0;
  }

  init(roomCode, humanCount, aiCount, budget, roomManager) {
    console.log(`🤖 Initializing ${aiCount} AI players (human: ${humanCount}, total: ${humanCount + aiCount})`);
    
    this.roomCode = roomCode;
    this.budget = budget;
    this.roomManager = roomManager;
    this.aiCount = aiCount;
    
    const teams = ['CSK', 'MI', 'RCB', 'KKR', 'DC', 'SRH', 'RR', 'PK', 'GT', 'LSG'];
    
    // Assign teams to AI players (skip teams already assigned to humans)
    const usedTeams = new Set();
    
    // Get teams already used by humans
    if (roomManager.rooms[roomCode]) {
      const room = roomManager.rooms[roomCode];
      Object.values(room.teamAssignments || {}).forEach(team => {
        usedTeams.add(team);
      });
    }
    
    // Create AI players
    for (let i = 1; i <= aiCount; i++) {
      // Find an available team
      let aiTeam;
      for (const team of teams) {
        if (!usedTeams.has(team)) {
          aiTeam = team;
          usedTeams.add(team);
          break;
        }
      }
      
      // If no team available, use next in list
      if (!aiTeam) {
        aiTeam = teams[(i - 1) % teams.length];
      }
      
      const aiName = `AI-Player${i}`;
      const behaviors = ['balanced', 'aggressive', 'conservative'];
      const behavior = behaviors[(i - 1) % behaviors.length];
      
      this.aiPlayers[aiName] = new AuctionPlannerAI(aiTeam, aiName, budget, behavior);
      
      console.log(`🤖 Created AI: ${aiName} (${aiTeam}) - Behavior: ${behavior}`);
    }
    
    return this.aiPlayers;
  }

  getAIPlayer(username) {
    return this.aiPlayers[username];
  }

  getAllAIPlayers() {
    return Object.values(this.aiPlayers);
  }

  processBids(playerData, currentBid, highestBidder, timeLeft) {
    const bids = [];
    
    Object.entries(this.aiPlayers).forEach(([aiName, ai]) => {
      // Skip if this AI is already the highest bidder
      if (highestBidder === aiName) {
        return;
      }
      
      const decision = ai.makeBidDecision(playerData, currentBid, timeLeft);
      
      if (decision) {
        bids.push({
          aiName: aiName,
          bidAmount: decision.bid,
          maxBid: decision.maxBid,
          reason: decision.reason,
          team: ai.teamName
        });
      }
    });
    
    // Sort bids by amount (highest first)
    bids.sort((a, b) => b.bidAmount - a.bidAmount);
    
    return bids;
  }

  updateAIPlayer(aiName, player, price) {
    const ai = this.aiPlayers[aiName];
    if (ai) {
      ai.addPlayer(player, price);
      console.log(`🤖 ${aiName} bought ${player.name} for ₹${price}Cr`);
    }
  }

  getAITeams() {
    const teams = {};
    Object.entries(this.aiPlayers).forEach(([aiName, ai]) => {
      teams[ai.teamName] = {
        owner: aiName,
        players: ai.players,
        totalSpent: ai.getTotalSpent(),
        totalRating: ai.players.reduce((sum, p) => sum + (parseFloat(p.rating) || 0), 0),
        isAI: true
      };
    });
    return teams;
  }
}

module.exports = { AuctionPlannerAI, AuctionPlannerAIManager };