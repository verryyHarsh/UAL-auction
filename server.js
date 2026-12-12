// server.js
require("dotenv").config();
const express = require("express");
const http = require("http");
const socketIo = require("socket.io");
const path = require("path");
const fs = require("fs");
const RoomManager = require("./roomManager");
const { AuctionPlannerAIManager } = require("./aiplayer");
const { buildRoomPlayers } = require("./auctionPool");
const { buildResults } = require("./resultsBuilder");
const { AuctionEngine } = require("./auctionEngine");

const app = express();
const server = http.createServer(app);
const io = socketIo(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const PORT = process.env.PORT || 3000;


app.use(express.static(path.join(__dirname, "public")));
app.use(express.json());

// Routes
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/auction", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "auction.html"));
});

// Players API
app.get("/players", (req, res) => {
  try {
    const roomCode = req.query.room;
    console.log(`Loading players for room: ${roomCode}`);
    
    const playersData = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "players.json"), "utf8"));
    const players = playersData.players || playersData;
    
    // With a room code: deterministic shuffle + deterministic ratings (shared with the AI, see auctionPool.js)
    if (roomCode) {
      const roomForRatings = roomManager.rooms[roomCode];
      const ratingMode = roomForRatings ? roomForRatings.ratingMode : "default";
      res.json({ players: buildRoomPlayers(roomCode, ratingMode) });
    } else {
      res.json({ players });
    }
  } catch (error) {
    console.error("Error loading players:", error);
    res.status(500).json({ error: "Failed to load players" });
  }
});

// Initialize Room Manager
const roomManager = new RoomManager();

// Socket.IO connection handling
// Only the room's creator (host or player-admin) may start / end the auction
function isRoomAdmin(room, socket) {
  return (room.users || []).some((u) => u.socketId === socket.id && u.isAdmin);
}

// Validates and applies a bid (human or AI). The engine owns all auction rules. Returns { ok, error }.
function placeBidInternal(room, username, rawAmount) {
  const roomData = roomManager.rooms[room];
  if (!roomData) return { ok: false, error: "Room not found" };
  if (!roomData.engine) return { ok: false, error: "The auction has not started yet" };
  return roomData.engine.placeBid(username, rawAmount);
}

io.on("connection", (socket) => {
  console.log(`✅ New connection: ${socket.id}`);

  // CREATE_ROOM event
  const handleCreateRoom = (data) => {
    try {
      // lobby.js sends { name, budget, aiPlayers }
      const username = data.username || data.name;
      const budget = data.budget;
      const aiCount = data.aiCount ?? data.aiPlayers ?? 0;
      const ratingMode = data.ratingMode === "random" ? "random" : "default";
      const hostOnly = data.role === "host" || data.hostOnly === true;
      console.log(`🚀 CREATE_ROOM attempt: ${username}, role: ${hostOnly ? "host" : "player"}, budget: ${budget}, AI: ${aiCount}, ratings: ${ratingMode}`);

      // Create room
      const roomCode = roomManager.createRoom(username, budget, aiCount, ratingMode, hostOnly);
      const room = roomManager.rooms[roomCode];
      
      // Add creator to room
      roomManager.addUserToRoom(roomCode, username, socket.id);
      
      // Get users list
      const users = room.users || [];
      
      // Initialize AI players if requested
      if (aiCount > 0) {
        try {
          const humanTeams = hostOnly ? 0 : 1;
          console.log(`🤖 Initializing ${aiCount} AI players (human teams: ${humanTeams}, total: ${humanTeams + aiCount})`);
          
          const aiManager = new AuctionPlannerAIManager();
          const aiPlayers = aiManager.init(roomCode, humanTeams, aiCount, budget, roomManager);
          
          // Add AI players to the room
          Object.keys(aiPlayers).forEach(aiName => {
            const aiPlayer = aiPlayers[aiName];
            
            // Assign team to AI
            roomManager.assignTeamToUser(roomCode, aiName, aiPlayer.teamName);
            
            // Add AI to users list
            if (!room.users.some(u => u.name === aiName)) {
              room.users.push({ name: aiName, isAdmin: false });
            }
          });
          
          // Store AI manager
          room.aiManager = aiManager;
          aiManager.attach({ placeBid: (rc, user, amount) => placeBidInternal(rc, user, amount).ok });
          
          console.log(`✅ Added ${Object.keys(aiPlayers).length} AI players to room ${roomCode}`);
        } catch (error) {
          console.error(`❌ AI initialization failed: ${error}`);
          // Continue even if AI fails
        }
      }
      
      // Emit room created successfully
      const createdPayload = {
        roomCode,
        users: room.users,
        teamAssignments: room.teamAssignments,
        budget: budget,
        hostOnly: room.hostOnly
      };
      socket.emit("ROOM_CREATED", createdPayload);
      socket.emit("roomCreated", createdPayload); // used by lobby.js
      
      console.log(`✅ Room ${roomCode} created. Total rooms: ${Object.keys(roomManager.rooms).length}`);
      
    } catch (error) {
      console.error(`❌ Room creation failed: ${error}`);
      socket.emit("ROOM_ERROR", { message: "Failed to create room" });
      socket.emit("roomError", "Failed to create room");
    }
  };
  socket.on("CREATE_ROOM", handleCreateRoom);
  socket.on("createRoom", handleCreateRoom);

  // JOIN_ROOM event
  const handleJoinRoom = (data) => {
    try {
      // lobby.js sends { name, roomCode }
      const roomCode = data.roomCode;
      const username = data.username || data.name;
      console.log(`🚪 JOIN_ROOM attempt: ${username} to ${roomCode}`);

      if (!roomManager.rooms[roomCode]) {
        socket.emit("ROOM_ERROR", { message: "Room not found" });
        socket.emit("roomError", "Room not found");
        return;
      }

      const room = roomManager.rooms[roomCode];
      
      // Check if user already exists
      const existingUser = room.users.find(u => u.name === username);
      if (existingUser) {
        // Update socket ID for reconnection
        existingUser.socketId = socket.id;
      } else {
        // Add new user
        roomManager.addUserToRoom(roomCode, username, socket.id);
      }

      // Join socket room
      socket.join(roomCode);
      
      // Emit success with room state
      const joinedPayload = {
        roomCode,
        users: room.users,
        teamAssignments: room.teamAssignments,
        auctionState: room.auctionState,
        playerTeams: room.playerTeams,
        teamData: room.teamData,
        budget: room.budget
      };
      socket.emit("ROOM_JOINED", joinedPayload);
      socket.emit("roomJoined", joinedPayload); // used by lobby.js

      // Notify all users in room
      io.to(roomCode).emit("userListUpdated", {
        users: room.users,
        teamAssignments: room.teamAssignments
      });

      console.log(`✅ ${username} joined room ${roomCode}. Total users: ${room.users.length}`);

    } catch (error) {
      console.error(`❌ Join room failed: ${error}`);
      const msg = error && error.message === "Room is full" ? "Room is full" : "Failed to join room";
      socket.emit("ROOM_ERROR", { message: msg });
      socket.emit("roomError", msg);
    }
  };
  socket.on("JOIN_ROOM", handleJoinRoom);
  socket.on("joinRoom", handleJoinRoom);

  // Join auction room (from auction.html)
  socket.on("joinAuctionRoom", (data) => {
    const { room, username, isAdmin } = data;
    console.log(`🎯 ${username} joining auction room: ${room}`);

    if (!roomManager.rooms[room]) {
      socket.emit("roomError", "Room not found");
      return;
    }

    socket.join(room);
    
    const roomData = roomManager.rooms[room];
    
    // Update user socket ID
    const user = roomData.users.find(u => u.name === username);
    const seated = !!roomData.teamAssignments[username] || (roomData.hostOnly && roomData.admin === username);
    if (user) {
      user.socketId = socket.id;
    } else if (!seated && roomData.engine) {
      // The auction already began: a new name cannot take a seat now, it can only watch
      roomData.users.push({ name: username, isAdmin: false, isHost: false, isSpectator: true, socketId: socket.id });
    } else {
      // The lobby socket disconnects on redirect, which removes the user; add them back
      try {
        roomManager.addUserToRoom(room, username, socket.id);
      } catch (e) {
        socket.emit("roomError", e.message);
        return;
      }
    }
    io.to(room).emit("userListUpdated", {
      users: roomData.users,
      teamAssignments: roomData.teamAssignments,
      hostOnly: roomData.hostOnly,
      admin: roomData.admin
    });

    // Send current room state
    socket.emit("roomState", {
      users: roomData.users,
      teamAssignments: roomData.teamAssignments,
      hostOnly: !!roomData.hostOnly,
      admin: roomData.admin,
      ratingMode: roomData.ratingMode || "default",
      budget: roomData.budget,
      results: roomData.results || null,
      auctionState: roomData.auctionState || {
        started: false,
        currentCategoryIndex: 0,
        currentPlayerIndex: 0
      },
      playerTeams: roomData.playerTeams || {},
      teamData: roomData.teamData || {},
      currentPlayer: roomData.currentPlayer || null,
      currentBid: roomData.currentBid || 0,
      highestBidder: roomData.highestBidder || null,
      timer: roomData.timer || 10,
      eliminated: roomData.eliminated || {},
      live: roomData.engine ? roomData.engine.snapshot() : null
    });

    // The auction pauses itself when everybody has left (a refresh counts). Resume once someone is back.
    const joined = roomData.users.find(u => u.name === username);
    if (roomData.engine && roomData.engine.autoPaused && joined && !joined.isSpectator) {
      setTimeout(() => {
        if (roomData.engine && roomData.engine.autoPaused) roomData.engine.resume();
      }, 1200);
    }

    console.log(`✅ ${username} joined auction room ${room}`);
  });

  // Start auction
  socket.on("startAuction", (roomCode) => {
    console.log(`▶️ Starting auction in room: ${roomCode}`);
    
    const room = roomManager.rooms[roomCode];
    if (!room) return;

    if (!isRoomAdmin(room, socket)) return;
    if (room.auctionState && room.auctionState.ended) {
      socket.emit("auctionNotice", "This auction has already finished.");
      return;
    }
    if (Object.keys(room.teamAssignments || {}).length === 0) {
      socket.emit("auctionNotice", "There are no teams yet. Add AI players or wait for people to join the room before starting.");
      return;
    }

    if (room.engine && !room.engine.finished) return; // already running (double click / refresh)

    if (room.aiManager) room.aiManager.shutdown();
    room.engine = new AuctionEngine({ io, roomCode, room });
    room.engine.start();
    console.log(`✅ Auction started in room ${roomCode} (${room.engine.queue.length} players in the queue)`);
  });

  // Pause auction
  socket.on("pauseAuction", (roomCode) => {
    const room = roomManager.rooms[roomCode];
    if (!room || !room.engine || !isRoomAdmin(room, socket)) return;
    console.log(`⏸️ Pausing auction in room: ${roomCode}`);
    room.engine.pause(false);
  });

  // Resume auction
  socket.on("resumeAuction", (roomCode) => {
    const room = roomManager.rooms[roomCode];
    if (!room || !room.engine || !isRoomAdmin(room, socket)) return;
    console.log(`▶️ Resuming auction in room: ${roomCode}`);
    room.engine.resume();
  });

  // End auction (the engine also ends it by itself when everybody left in the race is complete)
  socket.on("endAuction", (roomCode) => {
    const room = roomManager.rooms[roomCode];
    if (!room || !isRoomAdmin(room, socket)) return;
    if (room.auctionState && room.auctionState.ended) return;

    console.log(`⏹️ Ending auction in room: ${roomCode}`);
    if (room.engine) {
      room.engine.finish("admin");
    } else {
      room.auctionState = { ...(room.auctionState || {}), started: false, ended: true };
      room.results = buildResults(room);
      io.to(roomCode).emit("auctionEnded", { results: room.results });
    }
  });

  // Place bid
  socket.on("placeBid", (data) => {
    const { room, username, bidAmount } = data;
    console.log(`💰 Bid in ${room}: ${username} bids ₹${bidAmount}Cr`);
    const result = placeBidInternal(room, username, bidAmount);
    if (!result.ok && result.error !== "Room not found") {
      socket.emit("bidError", result.error);
    }
  });

  // Disconnect
  socket.on("disconnect", () => {
    console.log(`❌ Disconnected: ${socket.id}`);
    
    // Find and remove user from rooms
    Object.keys(roomManager.rooms).forEach(roomCode => {
      const room = roomManager.rooms[roomCode];
      const userIndex = room.users.findIndex(u => u.socketId === socket.id);
      
      if (userIndex !== -1) {
        const userName = room.users[userIndex].name;
        console.log(`👋 ${userName} disconnected from ${roomCode}`);
        
        // Remove user
        room.users.splice(userIndex, 1);
        
        // Notify remaining users
        io.to(roomCode).emit("userListUpdated", {
          users: room.users,
          teamAssignments: room.teamAssignments
        });
        
        // Nobody left watching: freeze the auction so a refresh never costs anyone a player
        if (!room.users.some(u => u.socketId && !u.isSpectator) && room.engine) {
          room.engine.pause(true);
        }

        // If room is empty, clean up after delay
        if (!room.users.some(u => u.socketId)) {
          setTimeout(() => {
            const r = roomManager.rooms[roomCode];
            if (r && !r.users.some(u => u.socketId)) {
              if (r.engine) r.engine.stop();
              if (r.aiManager) r.aiManager.shutdown();
              delete roomManager.rooms[roomCode];
              console.log(`🗑️  Cleaned up empty room: ${roomCode}`);
            }
          }, 300000); // 5 minutes
        }
      }
    });
  });
});

// Start server
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});