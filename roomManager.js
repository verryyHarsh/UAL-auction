// roomManager.js
// Keeps all auction rooms in memory. server.js reads/writes `rooms` directly
// and calls createRoom / addUserToRoom / assignTeamToUser.

const TEAMS = ["CSK", "MI", "RCB", "KKR", "DC", "SRH", "RR", "PK", "GT", "LSG"];
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no confusing 0/O/1/I

class RoomManager {
  constructor() {
    this.rooms = {};
  }

  generateRoomCode() {
    let code;
    do {
      code = "";
      for (let i = 0; i < 6; i++) {
        code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
      }
    } while (this.rooms[code]);
    return code;
  }

  // Returns the new room code
  createRoom(adminName, budget, aiCount = 0, ratingMode = "default", hostOnly = false) {
    const roomCode = this.generateRoomCode();

    this.rooms[roomCode] = {
      code: roomCode,
      admin: adminName,
      budget: parseFloat(budget) || 100,
      aiCount: aiCount || 0,
      hostOnly: !!hostOnly, // true = the creator only runs the auction (no team, no bidding)
      ratingMode: ratingMode === "random" ? "random" : "default", // "default" = players.json ratings, "random" = +/-1
      users: [], // [{ name, isAdmin, socketId }]
      teamAssignments: {}, // { username: "CSK" }
      teamData: {}, // { CSK: { players: [], totalSpent, totalRating } }
      playerTeams: {}, // { playerId: { team, price } }
      auctionState: {
        started: false,
        currentCategoryIndex: 0,
        currentPlayerIndex: 0,
      },
      currentPlayer: null,
      currentBid: 0,
      highestBidder: null,
      timer: 10,
      aiManager: null,
      createdAt: Date.now(),
    };

    return roomCode;
  }

  // Adds (or reconnects) a user. Humans automatically get a free team.
  addUserToRoom(roomCode, username, socketId) {
    const room = this.rooms[roomCode];
    if (!room) throw new Error("Room not found");

    const isHost = room.hostOnly && room.admin === username;
    const existing = room.users.find((u) => u.name === username);
    if (existing) {
      existing.socketId = socketId;
    } else {
      room.users.push({
        name: username,
        isAdmin: room.admin === username,
        isHost,
        socketId,
      });
    }

    // A host runs the auction but never owns a team
    if (isHost) return null;

    // Give a team if this user doesn't have one yet
    if (!room.teamAssignments[username]) {
      const freeTeam = this.getAvailableTeam(roomCode);
      if (!freeTeam) {
        // roll back the user we just added
        room.users = room.users.filter((u) => u.name !== username);
        throw new Error("Room is full");
      }
      room.teamAssignments[username] = freeTeam;
    }

    return room.teamAssignments[username];
  }

  // Explicitly set a user's team (used for AI players)
  assignTeamToUser(roomCode, username, teamName) {
    const room = this.rooms[roomCode];
    if (!room) throw new Error("Room not found");
    room.teamAssignments[username] = teamName;
    return teamName;
  }

  getAvailableTeam(roomCode) {
    const room = this.rooms[roomCode];
    if (!room) return null;
    const used = new Set(Object.values(room.teamAssignments));
    return TEAMS.find((t) => !used.has(t)) || null;
  }

  getRoom(roomCode) {
    return this.rooms[roomCode] || null;
  }

  deleteRoom(roomCode) {
    delete this.rooms[roomCode];
  }
}

module.exports = RoomManager;
