const hamburgerMenu = document.getElementById("hamburgerMenu");
const navMenu = document.getElementById("navMenu");

hamburgerMenu.addEventListener("click", () => {
  navMenu.classList.toggle("active");
});

// Close menu when clicking outside
document.addEventListener("click", (event) => {
  if (
    !hamburgerMenu.contains(event.target) &&
    !navMenu.contains(event.target)
  ) {
    navMenu.classList.remove("active");
  }
});
function showModal(message, type = "info", title = "Notice") {
  const modalEl = document.getElementById("alertModal");
  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
  const modalTitle = document.getElementById("modalTitle");
  const modalMessage = document.getElementById("modalMessage");

  const looks = {
    success: ["\u2705 Success", "#34d399"],
    error: ["\u274C Error", "#ff8a8a"],
    warning: ["\u26A0\uFE0F Warning", "#fbbf24"],
  };
  const look = looks[type];
  modalTitle.textContent = look ? look[0] : title;
  modalTitle.style.color = look ? look[1] : "#ffffff";
  modalMessage.textContent = message;
  modal.show();
}

const createRoomBtn = document.getElementById("createRoomBtn");
const joinRoomBtn = document.getElementById("joinRoomBtn");
const createRoomModal = document.getElementById("createRoomModal");
const joinRoomModal = document.getElementById("joinRoomModal");
const cancelCreate = document.getElementById("cancelCreate");
const cancelJoin = document.getElementById("cancelJoin");
const confirmCreate = document.getElementById("confirmCreate");
const confirmJoin = document.getElementById("confirmJoin");

// remember the player's name between the two forms
function rememberedName() {
  try { return localStorage.getItem("ual_name") || ""; } catch (e) { return ""; }
}
function rememberName(name) {
  try { localStorage.setItem("ual_name", name); } catch (e) {}
}

function focusField(id) {
  // only auto-focus where there is a real keyboard; on phones it would pop the keyboard open
  if (window.matchMedia && window.matchMedia("(hover: hover)").matches) {
    const el = document.getElementById(id);
    if (el) el.focus({ preventScroll: true });
  }
}

function openModal(modal, firstField, nameField) {
  modal.classList.add("active");
  document.documentElement.style.overflow = "hidden"; // no page scrollbar behind the form
  const name = document.getElementById(nameField);
  if (name && !name.value) name.value = rememberedName();
  focusField(name && name.value && firstField ? firstField : nameField);
}
function closeModals() {
  createRoomModal.classList.remove("active");
  joinRoomModal.classList.remove("active");
  document.documentElement.style.overflow = "";
}

createRoomBtn.addEventListener("click", () => {
  openModal(createRoomModal, null, "createName");
  updateCreateSummary();
});
joinRoomBtn.addEventListener("click", () => openModal(joinRoomModal, "roomCode", "joinName"));

cancelCreate.addEventListener("click", closeModals);
cancelJoin.addEventListener("click", closeModals);
document.getElementById("closeCreate").addEventListener("click", closeModals);
document.getElementById("closeJoin").addEventListener("click", closeModals);

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeModals();
  // Enter submits from any text field of an open form
  if (e.key === "Enter" && e.target && e.target.tagName === "INPUT" && e.target.type === "text") {
    if (createRoomModal.classList.contains("active")) confirmCreate.click();
    else if (joinRoomModal.classList.contains("active")) confirmJoin.click();
  }
});

// ================= SOCKET SETUP =================
const socket = io({
  reconnection: true,
  reconnectionAttempts: 5,
  reconnectionDelay: 1000,
});

// ================= FORM CHOICES (role / purse / AI teams / ratings) =================
const checkedValue = (name, fallback) =>
  (document.querySelector('input[name="' + name + '"]:checked') || { value: fallback }).value;
const getBudget = () => checkedValue("budget", "100");
const getAiCount = () => parseInt(checkedValue("aiCount", "0")) || 0;

function updateRoleUI() {
  const role = checkedValue("joinRole", "player");
  const hint = document.getElementById("roleHint");
  const ai = getAiCount();
  if (role === "host") {
    hint.textContent =
      ai > 0
        ? "You will run the auction without owning a team. The " + ai + " AI team" + (ai > 1 ? "s" : "") + " will bid, and friends can join with the room code."
        : "You will run the auction without owning a team. Share the room code so friends can join as players, or add AI teams.";
    confirmCreate.textContent = "Create & Host";
  } else {
    hint.textContent = "";
    confirmCreate.textContent = "Create Room";
  }
}

// a live preview of what is about to be created
function updateCreateSummary() {
  const role = checkedValue("joinRole", "player");
  const ai = getAiCount();
  const random = checkedValue("ratingMode", "default") === "random";
  const teams = (role === "host" ? 0 : 1) + ai;
  const who = role === "host" ? "You host" : ai > 0 ? "You + " + ai + " AI" : "You";
  const chips = [
    ["Purse", "\u20B9" + getBudget() + " Cr", true],
    ["Teams", teams > 0 ? teams + " ready" : "Friends join", false],
    ["Seats", who, false],
    ["Ratings", random ? "Random \u00B11" : "Default", false],
  ];
  document.getElementById("createSummary").innerHTML = chips
    .map(([k, v, gold]) => '<span class="s-chip' + (gold ? " gold" : "") + '"><i>' + k + "</i><b>" + v + "</b></span>")
    .join("");
}

document.querySelectorAll('#createRoomModal input[type="radio"]').forEach((r) =>
  r.addEventListener("change", () => {
    updateRoleUI();
    updateCreateSummary();
  })
);
updateRoleUI();
updateCreateSummary();

// room code: letters + numbers only, always upper-case, paste friendly
const roomCodeInput = document.getElementById("roomCode");
roomCodeInput.addEventListener("input", () => {
  const clean = roomCodeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (clean !== roomCodeInput.value) roomCodeInput.value = clean;
});
const pasteBtn = document.getElementById("pasteCode");
if (navigator.clipboard && navigator.clipboard.readText) {
  pasteBtn.hidden = false;
  pasteBtn.addEventListener("click", async () => {
    try {
      const text = await navigator.clipboard.readText();
      roomCodeInput.value = (text || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
      roomCodeInput.focus();
    } catch (e) {
      showModal("Your browser blocked paste access. Press Ctrl+V / long-press in the field instead.", "info");
    }
  });
}

// ================= CREATE ROOM =================
// Update the createRoom event handler
confirmCreate.addEventListener("click", () => {
  const name = document.getElementById("createName").value.trim();
  const budget = getBudget();
  const aiPlayers = getAiCount();
  const ratingMode =
    (document.querySelector('input[name="ratingMode"]:checked') || {}).value === "random" ? "random" : "default";
  const role =
    (document.querySelector('input[name="joinRole"]:checked') || {}).value === "host" ? "host" : "player";

  if (!name) {
    showModal("ENTER YOU NAME!", "error");
    return;
  }

  if (!budget) {
    showModal("PLEASE SELECT A BUDGET!", "error");
    return;
  }

  rememberName(name);

  // Show loading state
  confirmCreate.disabled = true;
  confirmCreate.textContent = "Creating...";

  socket.emit("createRoom", {
    name,
    budget: parseFloat(budget),
    aiPlayers: aiPlayers,
    ratingMode: ratingMode,
    role: role,
  });
});

// ================= JOIN ROOM =================
confirmJoin.addEventListener("click", () => {
  const name = document.getElementById("joinName").value.trim();
  const roomCode = document
    .getElementById("roomCode")
    .value.trim()
    .toUpperCase();

  if (!name || !roomCode) {
    showModal("PLEASE FILL ALL FIELDS!", "error");
    return;
  }

  rememberName(name);

  // Show loading state
  confirmJoin.disabled = true;
  confirmJoin.textContent = "Joining...";

  socket.emit("joinRoom", { name, roomCode });
});

// ================= SOCKET RESPONSES =================
socket.on("roomCreated", (data) => {
  console.log("✅ Room created:", data.roomCode);
  const user = document.getElementById("createName").value;
  const budget = getBudget();

  // Smooth redirect
  setTimeout(() => {
    const role = data.hostOnly ? "host" : "player";
    window.location.href = `/auction?room=${
      data.roomCode
    }&user=${encodeURIComponent(user)}&admin=true&role=${role}&budget=${budget}`;
  }, 500);
});

socket.on("roomJoined", (data) => {
  console.log("✅ Joined room:", data.roomCode);
  const user = document.getElementById("joinName").value;

  // Smooth redirect
  setTimeout(() => {
    window.location.href = `/auction?room=${
      data.roomCode
    }&user=${encodeURIComponent(user)}&admin=false&budget=${
      data.budget || 100
    }`;
  }, 500);
});

socket.on("roomError", (msg) => {
  showModal("⚠️ " + msg, "error");
  // Reset buttons
  confirmCreate.disabled = false;
  updateRoleUI();
  confirmJoin.disabled = false;
  confirmJoin.textContent = "Join Room";
});

// Connection handling
socket.on("connect", () => {
  console.log("🔗 Connected to server");
});

socket.on("disconnect", () => {
  console.log("🔌 Disconnected from server");
});

socket.on("reconnect", (attemptNumber) => {
  console.log("🔄 Reconnected after", attemptNumber, "attempts");
});

// Close modals when clicking outside
window.addEventListener("click", (event) => {
  if (event.target === createRoomModal) {
    createRoomModal.classList.remove("active");
  }
  if (event.target === joinRoomModal) {
    joinRoomModal.classList.remove("active");
  }
});

// Grid functionality
function createGrid() {
  const gridContainer = document.getElementById("gridContainer");
  if (!gridContainer) return;

  const gridSize = 70;
  const container = document.documentElement;
  const width = container.scrollWidth;
  const height = container.scrollHeight;

  const columns = Math.ceil(width / gridSize);
  const rows = Math.ceil(height / gridSize);

  gridContainer.style.gridTemplateColumns = `repeat(${columns}, ${gridSize}px)`;
  gridContainer.style.gridTemplateRows = `repeat(${rows}, ${gridSize}px)`;
  gridContainer.style.width = `${columns * gridSize}px`;
  gridContainer.style.height = `${rows * gridSize}px`;

  gridContainer.innerHTML = "";
  for (let i = 0; i < rows * columns; i++) {
    const gridLine = document.createElement("div");
    gridLine.classList.add("grid-line");
    gridContainer.appendChild(gridLine);
  }
}

function handleHover(event) {
  const gridContainer = document.getElementById("gridContainer");
  if (!gridContainer) return;

  const gridLines = gridContainer.querySelectorAll(".grid-line");
  const rect = gridContainer.getBoundingClientRect();
  const mouseX = event.clientX - rect.left;
  const mouseY = event.clientY - rect.top;

  const computedStyle = window.getComputedStyle(gridContainer);
  const columnSize = parseFloat(
    computedStyle.gridTemplateColumns.split(" ")[0]
  );
  const rowSize = parseFloat(computedStyle.gridTemplateRows.split(" ")[0]);

  const mouseCol = mouseX / columnSize;
  const mouseRow = mouseY / rowSize;
  const totalCols = Math.floor(rect.width / columnSize);

  gridLines.forEach((line, index) => {
    const col = index % totalCols;
    const row = Math.floor(index / totalCols);

    const distance = Math.sqrt(
      Math.pow(col - mouseCol, 2) + Math.pow(row - mouseRow, 2)
    );
    if (distance <= 1.5) {
      const distanceFactor = 1 - distance / 1.5;
      line.style.setProperty("--hover-intensity", distanceFactor);
      line.classList.add("hover-effect");
    } else {
      line.classList.remove("hover-effect");
      line.style.removeProperty("--hover-intensity");
    }
  });
}

// Initialize grid and events
createGrid();
window.addEventListener("resize", createGrid);
document.addEventListener("mousemove", handleHover);
