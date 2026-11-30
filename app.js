/**
 * ===================================================================
 * CUB 8-Ball - University 8-Ball Pool Ranking System
 * Pure Vanilla JavaScript (Zero build tools, GitHub Pages Ready)
 * 
 * Code Architecture:
 * - Local state management backed by LocalStorage for easy prototype demo
 * - Fully modularized functions with clear Firebase TODO comments:
 *     loginWithGoogle()
 *     saveStudentProfile()
 *     submitMatch()
 *     approveMatch()
 *     rejectMatch()
 * ===================================================================
 */

// Initial Seed Data (Used on first run or when reset is triggered)
const INITIAL_PLAYERS = [
  {
    uid: "player-101",
    email: "tanvir.261@cub.edu.bd",
    name: "Tanvir Ahmed",
    studentId: "261-115-001",
    department: "CSE - Batch 26",
    points: 1140,
    matchesPlayed: 9,
    wins: 7,
    losses: 2,
    avatar: "TA",
    profileLocked: true,
    joinedAt: "2026-10-10T12:00:00Z"
  },
  {
    uid: "player-102",
    email: "mahir.261@cub.edu.bd",
    name: "Mahir Faisal",
    studentId: "261-115-042",
    department: "CSE - Batch 26",
    points: 1085,
    matchesPlayed: 8,
    wins: 5,
    losses: 3,
    avatar: "MF",
    profileLocked: true,
    joinedAt: "2026-10-12T14:30:00Z"
  },
  {
    uid: "player-103",
    email: "samira.bba@cub.edu.bd",
    name: "Samira Rahman",
    studentId: "253-112-019",
    department: "BBA - Batch 25",
    points: 1060,
    matchesPlayed: 6,
    wins: 4,
    losses: 2,
    avatar: "SR",
    profileLocked: true,
    joinedAt: "2026-10-15T09:15:00Z"
  },
  {
    uid: "player-104",
    email: "ashikur.eee@cub.edu.bd",
    name: "Ashikur Rahman",
    studentId: "262-118-007",
    department: "EEE - Batch 26",
    points: 1020,
    matchesPlayed: 5,
    wins: 3,
    losses: 2,
    avatar: "AR",
    profileLocked: true,
    joinedAt: "2026-10-18T16:00:00Z"
  },
  {
    uid: "player-105",
    email: "nusrat.eng@cub.edu.bd",
    name: "Nusrat Jahan",
    studentId: "261-114-023",
    department: "English - Batch 26",
    points: 985,
    matchesPlayed: 5,
    wins: 2,
    losses: 3,
    avatar: "NJ",
    profileLocked: true,
    joinedAt: "2026-10-20T11:45:00Z"
  },
  {
    uid: "player-106",
    email: "sakib.bba@cub.edu.bd",
    name: "Sakib Al Hasan",
    studentId: "263-112-088",
    department: "BBA - Batch 26",
    points: 940,
    matchesPlayed: 4,
    wins: 1,
    losses: 3,
    avatar: "SH",
    profileLocked: true,
    joinedAt: "2026-10-22T15:20:00Z"
  }
];

const INITIAL_MATCHES = [
  {
    id: "match-001",
    submitterUid: "player-101",
    submitterName: "Tanvir Ahmed",
    submitterStudentId: "261-115-001",
    opponentUid: "player-102",
    opponentName: "Mahir Faisal",
    opponentStudentId: "261-115-042",
    claimedWinnerUid: "player-101", // Tanvir claimed he won
    status: "APPROVED", // PENDING | REJECTING | APPROVED | REJECTED
    pointsWon: 20,
    pointsLost: 15,
    notes: "CUB Student Lounge Table 1 • Fast run-out",
    createdAt: new Date(Date.now() - 3600000 * 5).toISOString(),
    approvedAt: new Date(Date.now() - 3600000 * 4.8).toISOString()
  },
  {
    id: "match-002",
    submitterUid: "player-103",
    submitterName: "Samira Rahman",
    submitterStudentId: "253-112-019",
    opponentUid: "player-105",
    opponentName: "Nusrat Jahan",
    opponentStudentId: "261-114-023",
    claimedWinnerUid: "player-103",
    status: "APPROVED",
    pointsWon: 20,
    pointsLost: 15,
    notes: "Corner pocket bank shot victory",
    createdAt: new Date(Date.now() - 3600000 * 24).toISOString(),
    approvedAt: new Date(Date.now() - 3600000 * 23.5).toISOString()
  },
  {
    id: "match-003",
    submitterUid: "player-102",
    submitterName: "Mahir Faisal",
    submitterStudentId: "261-115-042",
    opponentUid: "player-101", // Waiting for Tanvir to approve!
    opponentName: "Tanvir Ahmed",
    opponentStudentId: "261-115-001",
    claimedWinnerUid: "player-102", // Mahir claimed he won against Tanvir
    status: "PENDING",
    pointsWon: 20,
    pointsLost: 15,
    notes: "Table 2 rematch thriller",
    createdAt: new Date(Date.now() - 3600000 * 1.5).toISOString(),
    approvedAt: null
  }
];

// App State Keys
const STORAGE_KEYS = {
  PLAYERS: "cub_8ball_players_v1",
  MATCHES: "cub_8ball_matches_v1",
  CURRENT_USER_UID: "cub_8ball_current_uid_v1"
};

const REJECT_GRACE_PERIOD_MS = 20 * 60 * 1000;
let rejectionTimerId = null;

// Global in-memory state
let AppState = {
  players: [],
  matches: [],
  currentUser: null,
  activeTab: "leaderboard",
  activeDept: "ALL"
};

/* ===================================================================
   State Initialization & LocalStorage Helpers
   =================================================================== */

function initStore() {
  const storedPlayers = localStorage.getItem(STORAGE_KEYS.PLAYERS);
  const storedMatches = localStorage.getItem(STORAGE_KEYS.MATCHES);
  const storedUid = localStorage.getItem(STORAGE_KEYS.CURRENT_USER_UID);

  if (storedPlayers) {
    try {
      AppState.players = JSON.parse(storedPlayers);
    } catch (e) {
      AppState.players = [...INITIAL_PLAYERS];
    }
  } else {
    AppState.players = [...INITIAL_PLAYERS];
    persistPlayers();
  }

  if (storedMatches) {
    try {
      AppState.matches = JSON.parse(storedMatches);
    } catch (e) {
      AppState.matches = [...INITIAL_MATCHES];
    }
  } else {
    AppState.matches = [...INITIAL_MATCHES];
    persistMatches();
  }

  // Finalize any REJECTING matches whose 20-minute grace period already expired
  finalizeExpiredRejections();

  // Load active player or default to Tanvir (first user for easy testing)
  if (storedUid) {
    AppState.currentUser = AppState.players.find(p => p.uid === storedUid) || null;
  }
  if (!AppState.currentUser && AppState.players.length > 0) {
    AppState.currentUser = AppState.players[0]; // Default logged-in user
    localStorage.setItem(STORAGE_KEYS.CURRENT_USER_UID, AppState.currentUser.uid);
  }
}

function persistPlayers() {
  localStorage.setItem(STORAGE_KEYS.PLAYERS, JSON.stringify(AppState.players));
}

function persistMatches() {
  localStorage.setItem(STORAGE_KEYS.MATCHES, JSON.stringify(AppState.matches));
}

function resetDemoData() {
  if (confirm("Reset all players, points, and matches back to original demo values?")) {
    localStorage.removeItem(STORAGE_KEYS.PLAYERS);
    localStorage.removeItem(STORAGE_KEYS.MATCHES);
    localStorage.removeItem(STORAGE_KEYS.CURRENT_USER_UID);
    AppState.players = JSON.parse(JSON.stringify(INITIAL_PLAYERS));
    AppState.matches = JSON.parse(JSON.stringify(INITIAL_MATCHES));
    AppState.currentUser = AppState.players[0];
    persistPlayers();
    persistMatches();
    localStorage.setItem(STORAGE_KEYS.CURRENT_USER_UID, AppState.currentUser.uid);
    renderApp();
    showToast("Demo data successfully restored to defaults", "success");
  }
}

/* ===================================================================
   FIREBASE INTEGRATION READY API FUNCTIONS
   (All database mutations wrapped with clear TODO markers)
   =================================================================== */

/**
 * 1. Google Authentication & Login
 * // TODO: Replace with Firebase Auth:
 * // import { getAuth, signInWithPopup, GoogleAuthProvider } from "firebase/auth";
 * // const auth = getAuth();
 * // const provider = new GoogleAuthProvider();
 * // const result = await signInWithPopup(auth, provider);
 * // const user = result.user; // includes user.uid, user.email, user.displayName, user.photoURL
 */
async function loginWithGoogle(mockUid, googleUser = null) {
  // When mockUid is passed, switch to that existing mock player
  if (mockUid) {
    const existingPlayer = AppState.players.find(p => p.uid === mockUid);
    if (existingPlayer) {
      if (googleUser?.photoURL) {
        existingPlayer.photoURL = googleUser.photoURL;
        persistPlayers();
      }
      AppState.currentUser = existingPlayer;
      localStorage.setItem(STORAGE_KEYS.CURRENT_USER_UID, existingPlayer.uid);
      closeModal("modal-login");
      renderApp();
      showToast(`Welcome back, ${existingPlayer.name}!`, "success");
      return existingPlayer;
    }
  }

  // If testing new Google User login flow (simulates first-time sign-in):
  const mockNewUid = googleUser?.uid || ("google-" + Math.floor(1000 + Math.random() * 9000));
  const mockEmail = googleUser?.email || `student.${mockNewUid}@cub.edu.bd`;
  const mockName = googleUser?.displayName || googleUser?.name || "";
  const mockPhotoURL = googleUser?.photoURL || null;
  
  // Prompt onboarding
  closeModal("modal-login");
  openOnboardingModal({
    uid: mockNewUid,
    email: mockEmail,
    name: mockName,
    photoURL: mockPhotoURL
  });
}

/**
 * 2. Save Student Profile & Lock Student ID
 * // TODO: Replace with Firestore:
 * // import { doc, setDoc, getFirestore } from "firebase/firestore";
 * // const db = getFirestore();
 * // await setDoc(doc(db, "players", uid), newPlayerDoc);
 */
async function saveStudentProfile(profileData) {
  const { uid, email, name, studentId, department, photoURL } = profileData;

  // Validation: Check duplicate student ID
  const duplicate = AppState.players.find(
    p => p.studentId.trim().toLowerCase() === studentId.trim().toLowerCase() && p.uid !== uid
  );
  if (duplicate) {
    showToast(`Student ID ${studentId} is already registered to ${duplicate.name}!`, "error");
    return false;
  }

  let player = AppState.players.find(p => p.uid === uid);
  const initials = name.split(" ").map(n => n[0]).join("").substring(0, 2).toUpperCase() || "8B";

  if (!player) {
    player = {
      uid,
      email: email || `${studentId.replace(/-/g, "")}@cub.edu.bd`,
      name,
      studentId,
      department,
      points: 1000, // Default starting points
      matchesPlayed: 0,
      wins: 0,
      losses: 0,
      avatar: initials,
      photoURL: photoURL || null,
      profileLocked: true, // Permanent lock once saved
      joinedAt: new Date().toISOString()
    };
    AppState.players.push(player);
  } else {
    // Update existing (Student ID remains locked if already set)
    player.name = name;
    if (!player.profileLocked) {
      player.studentId = studentId;
      player.profileLocked = true;
    }
    player.department = department;
    player.avatar = initials;
    if (photoURL !== undefined) {
      player.photoURL = photoURL;
    }
  }

  AppState.currentUser = player;
  localStorage.setItem(STORAGE_KEYS.CURRENT_USER_UID, player.uid);
  persistPlayers();

  closeModal("modal-onboarding");
  renderApp();
  showToast(`Profile created! Welcome to CUB 8-Ball, ${player.name}!`, "success");
  return true;
}

/**
 * 3. Submit Match (Anti-Cheat: Pending Approval)
 * // TODO: Replace with Firestore:
 * // import { collection, addDoc } from "firebase/firestore";
 * // await addDoc(collection(db, "matches"), newMatchPayload);
 */
async function submitMatch(matchData) {
  const { opponentId, matchOutcome, notes } = matchData;

  if (!AppState.currentUser) {
    showToast("Please sign in first to submit a match result.", "error");
    openLoginModal();
    return false;
  }

  if (!opponentId) {
    showToast("Please select an opponent.", "error");
    return false;
  }

  if (opponentId === AppState.currentUser.uid) {
    showToast("You cannot select yourself as opponent.", "error");
    return false;
  }

  const opponent = AppState.players.find(p => p.uid === opponentId);
  if (!opponent) {
    showToast("Selected opponent not found.", "error");
    return false;
  }

  const claimedWinnerUid = matchOutcome === "I_WON" ? AppState.currentUser.uid : opponent.uid;

  // Visual loading feedback on Submit Button
  const submitBtn = document.getElementById("btn-submit-match");
  let originalBtnHTML = "";
  if (submitBtn) {
    originalBtnHTML = submitBtn.innerHTML;
    submitBtn.classList.add("is-submitting");
    submitBtn.disabled = true;
    submitBtn.innerHTML = `
      <span class="btn-spinner"></span>
      <span>Sending for Approval...</span>
    `;
  }

  // Brief tactile pause for natural feel before state save & view transition
  await new Promise(resolve => setTimeout(resolve, 350));

  const newMatch = {
    id: "match-" + Date.now(),
    submitterUid: AppState.currentUser.uid,
    submitterName: AppState.currentUser.name,
    submitterStudentId: AppState.currentUser.studentId,
    opponentUid: opponent.uid,
    opponentName: opponent.name,
    opponentStudentId: opponent.studentId,
    claimedWinnerUid,
    status: "PENDING", // Matches require opponent verification before points count
    pointsWon: 20,
    pointsLost: 15,
    notes: notes || "Friendly campus game",
    createdAt: new Date().toISOString(),
    approvedAt: null
  };

  AppState.matches.unshift(newMatch);
  persistMatches();

  showToast(`Match submitted! Sent to ${opponent.name} for verification.`, "success");

  // Restore button state
  if (submitBtn) {
    submitBtn.classList.remove("is-submitting");
    submitBtn.disabled = false;
    submitBtn.innerHTML = originalBtnHTML;
  }

  // Reset form & view
  const form = document.getElementById("match-submit-form");
  if (form) form.reset();
  clearSelectedOpponent();
  
  // Update badge counters immediately
  updateBadgeCounters();

  // Switch to approvals tab and open 'Sent by Me' so submitter sees their match immediately
  switchTab("approvals");
  setApprovalsSubView("sent");
  return true;
}

/**
 * 4. Approve Match (Anti-Cheat: Automatic Point Updates +20 / -15)
 * // TODO: Replace with Firestore Transaction / Cloud Function:
 * // Run transaction to update match status = 'APPROVED'
 * // and atomic increment winner points (+20) and decrement loser points (-15)
 */
async function approveMatch(matchId) {
  const match = AppState.matches.find(m => m.id === matchId);
  if (!match) {
    showToast("Match record not found.", "error");
    return false;
  }

  if (match.status !== "PENDING") {
    showToast(`Match is already ${match.status.toLowerCase()}.`, "warning");
    return false;
  }

  // Only the designated opponent (or admin) can approve
  if (AppState.currentUser && match.opponentUid !== AppState.currentUser.uid) {
    showToast("Only the opposing player can verify this match.", "error");
    return false;
  }

  // Mark approved
  match.status = "APPROVED";
  match.approvedAt = new Date().toISOString();

  // Determine winner and loser
  const winnerUid = match.claimedWinnerUid;
  const loserUid = (winnerUid === match.submitterUid) ? match.opponentUid : match.submitterUid;

  const winner = AppState.players.find(p => p.uid === winnerUid);
  const loser = AppState.players.find(p => p.uid === loserUid);

  if (winner) {
    winner.points = (winner.points || 1000) + 20;
    winner.wins = (winner.wins || 0) + 1;
    winner.matchesPlayed = (winner.matchesPlayed || 0) + 1;
  }

  if (loser) {
    // Avoid dropping below zero
    loser.points = Math.max(0, (loser.points || 1000) - 15);
    loser.losses = (loser.losses || 0) + 1;
    loser.matchesPlayed = (loser.matchesPlayed || 0) + 1;
  }

  persistMatches();
  persistPlayers();

  renderApp();
  showToast("Match approved! Points updated (+20 / -15).", "success");
  return true;
}

/**
 * 5. Reject Match (Anti-Cheat: Disputed Match with 20-Minute Undo Grace Period)
 * // TODO: Replace with Firestore:
 * // await updateDoc(doc(db, "matches", matchId), {
 * //   status: 'REJECTING',
 * //   rejectExpiresAt: Date.now() + 20 * 60 * 1000
 * // });
 */
async function rejectMatch(matchId) {
  const match = AppState.matches.find(m => m.id === matchId);
  if (!match) return false;

  if (match.opponentUid !== AppState.currentUser?.uid) {
    showToast("Only the opposing player can reject this match.", "error");
    return false;
  }

  if (match.status !== "PENDING") {
    showToast(`Match is already ${match.status.toLowerCase()}.`, "warning");
    return false;
  }

  match.status = "REJECTING";
  match.rejectExpiresAt = Date.now() + REJECT_GRACE_PERIOD_MS;
  persistMatches();
  renderApp();
  showToast("Match marked for rejection. You have 20 minutes to undo.", "warning");
  return true;
}

/**
 * 5b. Undo Match Rejection (Restore REJECTING -> PENDING within grace period)
 * // TODO: Replace with Firestore:
 * // await updateDoc(doc(db, "matches", matchId), {
 * //   status: 'PENDING',
 * //   rejectExpiresAt: deleteField()
 * // });
 */
async function undoRejectMatch(matchId) {
  const match = AppState.matches.find(m => m.id === matchId);
  if (!match) return false;

  if (match.opponentUid !== AppState.currentUser?.uid) {
    showToast("Only the opposing player can undo this rejection.", "error");
    return false;
  }

  if (match.status !== "REJECTING") {
    showToast("This match is no longer in the undo grace period.", "warning");
    return false;
  }

  if (match.rejectExpiresAt && Date.now() >= match.rejectExpiresAt) {
    finalizeExpiredRejections();
    renderApp();
    showToast("The 20-minute grace period has already expired.", "error");
    return false;
  }

  match.status = "PENDING";
  delete match.rejectExpiresAt;
  delete match.rejectedAt;
  persistMatches();
  renderApp();
  showToast("Rejection undone! Match restored to pending approval.", "success");
  return true;
}

/**
 * Finalize any REJECTING matches whose 20-minute grace period has elapsed
 * // TODO: Replace with Firestore Scheduled Function / TTL check:
 * // await updateDoc(doc(db, "matches", matchId), { status: 'REJECTED' });
 */
function finalizeExpiredRejections() {
  const now = Date.now();
  let hasFinalized = false;

  AppState.matches.forEach(match => {
    if (match.status === "REJECTING" && (!match.rejectExpiresAt || now >= match.rejectExpiresAt)) {
      match.status = "REJECTED";
      match.rejectedAt = new Date().toISOString();
      delete match.rejectExpiresAt;
      hasFinalized = true;
    }
  });

  if (hasFinalized) {
    persistMatches();
  }

  return hasFinalized;
}

function formatCountdown(expiresAt) {
  const remainingMs = Math.max(0, (expiresAt || 0) - Date.now());
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function updateLiveCountdowns() {
  const finalized = finalizeExpiredRejections();
  if (finalized) {
    renderApprovals();
    renderProfile();
    updateBadgeCounters();
    showToast("20-minute grace period expired. Disputed match finalized as rejected.", "warning");
  }

  AppState.matches.forEach(match => {
    if (match.status !== "REJECTING") return;
    const countdown = formatCountdown(match.rejectExpiresAt);

    document.querySelectorAll(`[data-countdown-inbox="${match.id}"]`).forEach(el => {
      el.textContent = `⏳ Rejecting in ${countdown}`;
    });
    document.querySelectorAll(`[data-countdown-sent="${match.id}"]`).forEach(el => {
      el.textContent = `Opponent disputed • Finalizing in ${countdown}`;
    });
    document.querySelectorAll(`[data-countdown-profile="${match.id}"]`).forEach(el => {
      el.textContent = `⏳ Rejecting (${countdown})`;
    });
  });
}

function startRejectionTimer() {
  if (rejectionTimerId) {
    clearInterval(rejectionTimerId);
  }
  rejectionTimerId = setInterval(updateLiveCountdowns, 1000);
}

/**
 * 6. Sign Out
 * // TODO: Replace with Firebase Auth:
 * // await signOut(auth);
 */
function logoutUser() {
  AppState.currentUser = null;
  localStorage.removeItem(STORAGE_KEYS.CURRENT_USER_UID);
  renderApp();
  showToast("You have been signed out.", "info");
}

/* ===================================================================
   UI Rendering Functions
   =================================================================== */

function renderApp() {
  renderHeaderAuth();
  renderLeaderboard();
  renderRecentMatches();
  renderSubmitMatchView();
  renderApprovals();
  renderProfile();
  updateBadgeCounters();
}

/**
 * Render Header User Widget / Sign In button
 */
function renderHeaderAuth() {
  const btnLogin = document.getElementById("btn-open-login");
  const userPill = document.getElementById("user-header-pill");
  const avatarEl = document.getElementById("header-user-avatar");
  const nameEl = document.getElementById("header-user-name");
  const ptsEl = document.getElementById("header-user-pts");

  if (AppState.currentUser) {
    if (btnLogin) btnLogin.classList.add("hidden");
    if (userPill) {
      userPill.classList.remove("hidden");
      if (avatarEl) avatarEl.innerHTML = renderAvatarHTML(AppState.currentUser);
      if (nameEl) nameEl.textContent = AppState.currentUser.name;
      if (ptsEl) ptsEl.textContent = `${AppState.currentUser.points} pts`;
    }
  } else {
    if (btnLogin) btnLogin.classList.remove("hidden");
    if (userPill) userPill.classList.add("hidden");
  }
}

/**
 * Match player's department string against quick-filter chip
 */
function matchesDepartment(player, deptFilter) {
  if (!deptFilter || deptFilter === "ALL") return true;
  const dept = (player.department || "").toUpperCase();
  if (deptFilter === "ENG") {
    return /\bENG\b|\bENGLISH\b/.test(dept);
  }
  return dept.includes(deptFilter);
}

/**
 * Render Live Leaderboard & Podium
 */
function renderLeaderboard() {
  const container = document.getElementById("leaderboard-container");
  const podiumContainer = document.getElementById("podium-section");
  const searchInput = document.getElementById("leaderboard-search");
  const playersCountLabel = document.getElementById("players-count-label");

  // Hero stats
  const totalPlayersEl = document.getElementById("stat-total-players");
  const totalMatchesEl = document.getElementById("stat-total-matches");
  const topScoreEl = document.getElementById("stat-top-score");

  const query = (searchInput?.value || "").trim().toLowerCase();
  const activeDept = AppState.activeDept || "ALL";
  const isFiltered = Boolean(query) || activeDept !== "ALL";

  // Sort players descending by points, then win rate, then matches
  const sortedPlayers = [...AppState.players].sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    const aRate = a.matchesPlayed > 0 ? a.wins / a.matchesPlayed : 0;
    const bRate = b.matchesPlayed > 0 ? b.wins / b.matchesPlayed : 0;
    return bRate - aRate;
  });

  // Calculate Hero Quick Stats
  if (totalPlayersEl) totalPlayersEl.textContent = AppState.players.length;
  const approvedMatchesCount = AppState.matches.filter(m => m.status === "APPROVED").length;
  if (totalMatchesEl) totalMatchesEl.textContent = approvedMatchesCount;
  if (topScoreEl) topScoreEl.textContent = sortedPlayers.length > 0 ? sortedPlayers[0].points : 1000;

  // Render Top 3 Podium (2nd, 1st, 3rd visual podium order) when unfiltered
  if (podiumContainer) {
    if (sortedPlayers.length >= 2 && !isFiltered) {
      podiumContainer.style.display = "grid";
      const p1 = sortedPlayers[0];
      const p2 = sortedPlayers[1];
      const p3 = sortedPlayers[2] || null;

      podiumContainer.innerHTML = `
        <!-- Rank 2 (Silver) -->
        <div class="podium-card rank-2">
          <div class="podium-avatar-wrap">
            <div class="podium-avatar">${renderAvatarHTML(p2)}</div>
            <span class="podium-badge">#2</span>
          </div>
          <div class="podium-name" title="${escapeHtml(p2.name)}">${escapeHtml(p2.name)}</div>
          <div class="podium-id">${escapeHtml(p2.studentId)}</div>
          <div class="podium-points">${p2.points} pts</div>
        </div>

        <!-- Rank 1 (Gold) -->
        <div class="podium-card rank-1">
          <span class="podium-crown">👑</span>
          <div class="podium-avatar-wrap">
            <div class="podium-avatar">${renderAvatarHTML(p1)}</div>
            <span class="podium-badge">#1</span>
          </div>
          <div class="podium-name" title="${escapeHtml(p1.name)}">${escapeHtml(p1.name)}</div>
          <div class="podium-id">${escapeHtml(p1.studentId)}</div>
          <div class="podium-points">${p1.points} pts</div>
        </div>

        <!-- Rank 3 (Bronze) -->
        ${p3 ? `
          <div class="podium-card rank-3">
            <div class="podium-avatar-wrap">
              <div class="podium-avatar">${renderAvatarHTML(p3)}</div>
              <span class="podium-badge">#3</span>
            </div>
            <div class="podium-name" title="${escapeHtml(p3.name)}">${escapeHtml(p3.name)}</div>
            <div class="podium-id">${escapeHtml(p3.studentId)}</div>
            <div class="podium-points">${p3.points} pts</div>
          </div>
        ` : `
          <div class="podium-card rank-3" style="opacity: 0.5;">
            <div class="podium-avatar-wrap"><div class="podium-avatar">?</div></div>
            <div class="podium-name">Awaiting #3</div>
            <div class="podium-points">1000 pts</div>
          </div>
        `}
      `;
    } else {
      podiumContainer.style.display = "none";
    }
  }

  // Filter players; when unfiltered with podium visible, start list from Rank #4
  const baseList = (!isFiltered && sortedPlayers.length >= 2)
    ? sortedPlayers.slice(3)
    : sortedPlayers;

  const filteredPlayers = baseList.filter(p => {
    if (!matchesDepartment(p, activeDept)) return false;
    if (!query) return true;
    return p.name.toLowerCase().includes(query) || p.studentId.toLowerCase().includes(query);
  });

  if (playersCountLabel) {
    if (isFiltered) {
      const deptSuffix = activeDept !== "ALL" ? ` in ${activeDept}` : "";
      playersCountLabel.textContent = `Found ${filteredPlayers.length} matching player${filteredPlayers.length === 1 ? '' : 's'}${deptSuffix}`;
    } else if (sortedPlayers.length > 3) {
      playersCountLabel.textContent = `Ranks #4–#${sortedPlayers.length} (Top 3 on podium)`;
    } else {
      playersCountLabel.textContent = `Top ${sortedPlayers.length} ranked on podium`;
    }
  }

  if (!container) return;

  if (filteredPlayers.length === 0) {
    if (!isFiltered && sortedPlayers.length >= 2) {
      container.innerHTML = "";
      return;
    }

    const emptyDetail = activeDept !== "ALL" && !query
      ? `No players found in <strong>${escapeHtml(activeDept)}</strong>.`
      : `No student matching "<strong>${escapeHtml(query)}</strong>"${activeDept !== "ALL" ? ` in <strong>${escapeHtml(activeDept)}</strong>` : ""} was found.`;

    container.innerHTML = `
      <div class="empty-state-card">
        <div class="empty-icon">🔍</div>
        <h4>No Players Found</h4>
        <p>${emptyDetail}</p>
      </div>
    `;
    return;
  }

  container.innerHTML = filteredPlayers.map((player) => {
    // True global rank
    const globalRank = sortedPlayers.findIndex(p => p.uid === player.uid) + 1;
    const isMe = AppState.currentUser && AppState.currentUser.uid === player.uid;

    let rankClass = "lb-rank-num";
    let rankBadgeText = `#${globalRank}`;
    if (globalRank === 1) { rankClass += " top-1"; rankBadgeText = "🥇"; }
    else if (globalRank === 2) { rankClass += " top-2"; rankBadgeText = "🥈"; }
    else if (globalRank === 3) { rankClass += " top-3"; rankBadgeText = "🥉"; }

    const winRate = player.matchesPlayed > 0 
      ? Math.round((player.wins / player.matchesPlayed) * 100) 
      : 0;

    return `
      <div class="lb-player-row ${isMe ? 'is-current-user' : ''}" data-uid="${player.uid}">
        <div class="lb-left-cluster">
          <div class="${rankClass}">${rankBadgeText}</div>
          <div class="lb-avatar">${renderAvatarHTML(player)}</div>
          <div class="lb-info">
            <span class="lb-name">${escapeHtml(player.name)}</span>
            <span class="lb-sub">
              <span>${escapeHtml(player.studentId)}</span> • <span>${escapeHtml(player.department || 'CUB')}</span>
            </span>
          </div>
        </div>

        <div class="lb-right-cluster">
          <span class="lb-pts">${player.points} <small style="font-size:0.7em">PTS</small></span>
          <span class="lb-record">
            <span class="w">${player.wins}W</span> - <span class="l">${player.losses}L</span> 
            (${winRate}%)
          </span>
        </div>
      </div>
    `;
  }).join("");
}

/**
 * Render Recent Verified Matches Feed
 */
function renderRecentMatches() {
  const container = document.getElementById("recent-matches-container");
  if (!container) return;

  const approvedMatches = AppState.matches
    .filter(m => m.status === "APPROVED")
    .sort((a, b) => new Date(b.approvedAt || b.createdAt) - new Date(a.approvedAt || a.createdAt))
    .slice(0, 6);

  if (approvedMatches.length === 0) {
    container.innerHTML = `
      <div class="empty-state-card">
        <div class="empty-icon">🎱</div>
        <h4>No Verified Matches Yet</h4>
        <p>Submit and approve match reports to see them in the live campus feed.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = approvedMatches.map(match => {
    const winnerName = match.claimedWinnerUid === match.submitterUid 
      ? match.submitterName 
      : match.opponentName;
    const loserName = match.claimedWinnerUid === match.submitterUid 
      ? match.opponentName 
      : match.submitterName;
    const winner = AppState.players.find(p => p.uid === match.claimedWinnerUid)
      || AppState.players.find(p => p.name === winnerName)
      || { name: winnerName };

    const timeAgo = formatTimeAgo(new Date(match.approvedAt || match.createdAt));

    return `
      <div class="match-feed-card">
        <div class="feed-vs-block">
          <div class="feed-winner-avatar">${renderAvatarHTML(winner)}</div>
          <div class="feed-text">
            <div class="feed-headline">
              <strong>${escapeHtml(winnerName)}</strong> defeated ${escapeHtml(loserName)}
            </div>
            <div class="feed-meta">
              ${escapeHtml(match.notes || 'Verified match')} • ${timeAgo}
            </div>
          </div>
        </div>
        <div class="feed-pts-badge">+20 pts</div>
      </div>
    `;
  }).join("");
}

/**
 * Render Submit Match Form View (Opponent Selector etc.)
 */
function renderSubmitMatchView() {
  const loginPrompt = document.getElementById("submit-login-prompt");
  const matchForm = document.getElementById("match-submit-form");
  const subAvatar = document.getElementById("submit-curr-avatar");
  const subName = document.getElementById("submit-curr-name");
  const subId = document.getElementById("submit-curr-id");

  if (!AppState.currentUser) {
    if (loginPrompt) loginPrompt.classList.remove("hidden");
    if (matchForm) matchForm.classList.add("hidden");
    return;
  }

  if (loginPrompt) loginPrompt.classList.add("hidden");
  if (matchForm) matchForm.classList.remove("hidden");

  if (subAvatar) subAvatar.innerHTML = renderAvatarHTML(AppState.currentUser);
  if (subName) subName.textContent = AppState.currentUser.name;
  if (subId) subId.textContent = `ID: ${AppState.currentUser.studentId} • ${AppState.currentUser.department || 'CUB'}`;

  // Populate opponents in dropdown
  renderOpponentsDropdown();
}

/**
 * Render Opponents Combobox list
 */
function renderOpponentsDropdown(filterText = "") {
  const list = document.getElementById("opponent-options-list");
  if (!list) return;

  const currentUid = AppState.currentUser?.uid;
  const filtered = AppState.players.filter(p => {
    if (p.uid === currentUid) return false;
    if (!filterText) return true;
    const q = filterText.toLowerCase();
    return p.name.toLowerCase().includes(q) || p.studentId.toLowerCase().includes(q);
  });

  if (filtered.length === 0) {
    list.innerHTML = `<div class="option-item" style="color:var(--text-dim); cursor:default;">No opponents found</div>`;
    return;
  }

  list.innerHTML = filtered.map(p => `
    <div class="option-item" data-opp-id="${p.uid}" data-opp-name="${escapeHtml(p.name)}" data-opp-studid="${escapeHtml(p.studentId)}" data-opp-avatar="${escapeHtml(p.avatar || '🎱')}" data-opp-photourl="${escapeHtml(p.photoURL || '')}">
      <div class="opt-info">
        <span class="opt-name">${escapeHtml(p.name)}</span>
        <span class="opt-id">${escapeHtml(p.studentId)} • ${escapeHtml(p.department || '')}</span>
      </div>
      <span class="opt-pts">${p.points} pts</span>
    </div>
  `).join("");
}

function selectOpponent(player) {
  const hiddenInput = document.getElementById("selected-opponent-id-val");
  const pill = document.getElementById("selected-opponent-card");
  const searchInput = document.getElementById("opponent-search-input");
  const oppList = document.getElementById("opponent-options-list");

  const oppAvatar = document.getElementById("selected-opp-avatar");
  const oppName = document.getElementById("selected-opp-name");
  const oppId = document.getElementById("selected-opp-id");

  if (hiddenInput) hiddenInput.value = player.uid;
  if (oppAvatar) oppAvatar.innerHTML = renderAvatarHTML(player);
  if (oppName) oppName.textContent = player.name;
  if (oppId) oppId.textContent = `ID: ${player.studentId}`;

  if (pill) pill.classList.remove("hidden");
  if (searchInput) searchInput.classList.add("hidden");
  if (oppList) oppList.classList.add("hidden");
}

function clearSelectedOpponent() {
  const hiddenInput = document.getElementById("selected-opponent-id-val");
  const pill = document.getElementById("selected-opponent-card");
  const searchInput = document.getElementById("opponent-search-input");

  if (hiddenInput) hiddenInput.value = "";
  if (pill) pill.classList.add("hidden");
  if (searchInput) {
    searchInput.classList.remove("hidden");
    searchInput.value = "";
  }
}

function setApprovalsSubView(view) {
  document.querySelectorAll("[data-approval-view]").forEach(b => {
    b.classList.toggle("active", b.dataset.approvalView === view);
  });

  const inboxList = document.getElementById("approvals-inbox-list");
  const sentList = document.getElementById("approvals-sent-list");

  if (view === "inbox") {
    inboxList?.classList.remove("hidden");
    sentList?.classList.add("hidden");
  } else {
    inboxList?.classList.add("hidden");
    sentList?.classList.remove("hidden");
  }
}

/**
 * Render Approvals Tab (Awaiting my approval vs Sent by me)
 */
function renderApprovals() {
  const inboxContainer = document.getElementById("approvals-inbox-list");
  const sentContainer = document.getElementById("approvals-sent-list");
  const inboxCountEl = document.getElementById("inbox-count");
  const sentCountEl = document.getElementById("sent-count");

  if (!AppState.currentUser) {
    const authPrompt = `
      <div class="auth-gate-card">
        <div class="gate-icon">🛡️</div>
        <h3>Sign In to Review Approvals</h3>
        <p>You must be signed in with your CUB account to approve or verify games.</p>
        <button class="btn-primary glow-btn" onclick="openLoginModal()">Sign In with Google</button>
      </div>
    `;
    if (inboxContainer) inboxContainer.innerHTML = authPrompt;
    if (sentContainer) sentContainer.innerHTML = authPrompt;
    return;
  }

  const myUid = AppState.currentUser.uid;

  // Matches waiting for MY signature or in rejection grace period (I am the opponent)
  const inboxMatches = AppState.matches.filter(
    m => m.opponentUid === myUid && (m.status === "PENDING" || m.status === "REJECTING")
  );
  
  // Matches submitted by ME that are pending, rejecting, or resolved
  const sentMatches = AppState.matches.filter(m => m.submitterUid === myUid);

  if (inboxCountEl) inboxCountEl.textContent = inboxMatches.length;
  if (sentCountEl) sentCountEl.textContent = sentMatches.length;

  // Render Inbox (Needs Action or Undo Grace Period)
  if (inboxContainer) {
    if (inboxMatches.length === 0) {
      inboxContainer.innerHTML = `
        <div class="empty-state-card">
          <div class="empty-icon">✅</div>
          <h4>All Caught Up!</h4>
          <p>No matches are currently awaiting your verification.</p>
        </div>
      `;
    } else {
      inboxContainer.innerHTML = inboxMatches.map(match => {
        const timeAgo = formatTimeAgo(new Date(match.createdAt));
        const submitterWon = match.claimedWinnerUid === match.submitterUid;
        const isRejecting = match.status === "REJECTING";

        const narrative = submitterWon 
          ? `<strong>${escapeHtml(match.submitterName)}</strong> claims they <strong>won</strong> against you.`
          : `<strong>${escapeHtml(match.submitterName)}</strong> reported that <strong>you won</strong> against them!`;

        const impactBadge = submitterWon
          ? `<span class="claim-impact-badge impact-loss">-15 pts for you</span>`
          : `<span class="claim-impact-badge impact-win">+20 pts for you</span>`;

        const topRightBadge = isRejecting
          ? `<span class="status-badge-pill status-rejecting" data-countdown-inbox="${match.id}">⏳ Rejecting in ${formatCountdown(match.rejectExpiresAt)}</span>`
          : `<span class="approval-time-badge">${timeAgo}</span>`;

        const actionsSection = isRejecting
          ? `
            <div class="approval-undo-row">
              <div class="undo-grace-note">Disputed • Rejection finalizes automatically when timer hits 00:00</div>
              <button class="btn-undo-reject" onclick="undoRejectMatch('${match.id}')">
                <span>↩️ Undo Rejection</span>
              </button>
            </div>
          `
          : `
            <div class="approval-actions-row">
              <button class="btn-approve" onclick="approveMatch('${match.id}')">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5">
                  <polyline points="20 6 9 17 4 12"/>
                </svg>
                <span>Approve Result</span>
              </button>
              <button class="btn-reject" onclick="rejectMatch('${match.id}')">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">
                  <line x1="18" y1="6" x2="6" y2="18"/>
                  <line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
                <span>Dispute / Reject</span>
              </button>
            </div>
          `;

        const submitter = AppState.players.find(p => p.uid === match.submitterUid)
          || { name: match.submitterName, avatar: match.submitterName?.[0] || "🎱" };

        return `
          <div class="approval-card ${isRejecting ? 'is-rejecting' : 'needs-action'}" data-match-id="${match.id}">
            <div class="approval-card-top">
              <div class="approval-sender-cluster">
                <div class="avatar-sm">${renderAvatarHTML(submitter)}</div>
                <div>
                  <strong>${escapeHtml(match.submitterName)}</strong>
                  <div class="lb-sub">ID: ${escapeHtml(match.submitterStudentId)}</div>
                </div>
              </div>
              ${topRightBadge}
            </div>

            <div class="approval-claim-box">
              <div class="claim-narrative">${narrative}</div>
              ${impactBadge}
            </div>

            ${match.notes ? `<div style="font-size:0.78rem; color:var(--text-muted);">Note: "${escapeHtml(match.notes)}"</div>` : ''}

            ${actionsSection}
          </div>
        `;
      }).join("");
    }
  }

  // Render Sent Matches List
  if (sentContainer) {
    if (sentMatches.length === 0) {
      sentContainer.innerHTML = `
        <div class="empty-state-card">
          <div class="empty-icon">📤</div>
          <h4>No Submitted Matches</h4>
          <p>Matches you record will show their approval status here.</p>
        </div>
      `;
    } else {
      sentContainer.innerHTML = sentMatches.map(match => {
        const timeAgo = formatTimeAgo(new Date(match.createdAt));
        const iClaimedWin = match.claimedWinnerUid === myUid;
        const isRejecting = match.status === "REJECTING";

        let statusClass = "status-pending";
        let statusText = "Pending Opponent Approval";
        if (match.status === "APPROVED") {
          statusClass = "status-approved";
          statusText = "Approved (+20 / -15 Applied)";
        } else if (isRejecting) {
          statusClass = "status-rejecting";
          statusText = `Opponent disputed • Finalizing in ${formatCountdown(match.rejectExpiresAt)}`;
        } else if (match.status === "REJECTED") {
          statusClass = "status-rejected";
          statusText = "Disputed / Rejected";
        }

        const countdownAttr = isRejecting ? `data-countdown-sent="${match.id}"` : "";

        return `
          <div class="approval-card ${isRejecting ? 'is-rejecting' : ''}">
            <div class="approval-card-top">
              <div>
                <strong>Against: ${escapeHtml(match.opponentName)}</strong>
                <div class="lb-sub">ID: ${escapeHtml(match.opponentStudentId)}</div>
              </div>
              <span class="approval-time-badge">${timeAgo}</span>
            </div>

            <div class="approval-claim-box">
              <div class="claim-narrative">
                You reported: <strong>${iClaimedWin ? 'I Won' : 'Opponent Won'}</strong>
              </div>
              <span class="status-badge-pill ${statusClass}" ${countdownAttr}>${statusText}</span>
            </div>
          </div>
        `;
      }).join("");
    }
  }
}

/**
 * Render Player Profile View & Personal Match History
 */
function renderProfile() {
  const pAvatar = document.getElementById("prof-avatar") || document.getElementById("profile-avatar");
  const pRank = document.getElementById("prof-rank-badge");
  const pName = document.getElementById("prof-full-name");
  const pId = document.getElementById("prof-student-id");
  const pDept = document.getElementById("prof-dept");

  const pPoints = document.getElementById("prof-points");
  const pMatches = document.getElementById("prof-matches");
  const pWins = document.getElementById("prof-wins");
  const pLosses = document.getElementById("prof-losses");
  const pWinrate = document.getElementById("prof-winrate");
  const pWinrateBar = document.getElementById("prof-winrate-bar");
  const pHistoryContainer = document.getElementById("prof-history-container");
  const pHistoryCount = document.getElementById("prof-history-count");

  if (!AppState.currentUser) {
    if (pAvatar) pAvatar.textContent = "🎱";
    if (pName) pName.textContent = "Guest Student";
    if (pId) pId.textContent = "Sign in to view stats";
    if (pDept) pDept.textContent = "CUB Pool League";
    if (pPoints) pPoints.textContent = "1000";
    if (pMatches) pMatches.textContent = "0";
    if (pWins) pWins.textContent = "0";
    if (pLosses) pLosses.textContent = "0";
    if (pWinrate) pWinrate.textContent = "0%";
    if (pWinrateBar) pWinrateBar.style.width = "0%";
    if (pHistoryContainer) {
      pHistoryContainer.innerHTML = `
        <div class="auth-gate-card">
          <div class="gate-icon">👤</div>
          <h3>Profile Locked</h3>
          <p>Please log in with Google to view your personal match history and rank progression.</p>
          <button class="btn-primary glow-btn" onclick="openLoginModal()">Continue with Google</button>
        </div>
      `;
    }
    return;
  }

  const u = AppState.currentUser;

  // Calculate user rank
  const sorted = [...AppState.players].sort((a, b) => b.points - a.points);
  const myRank = sorted.findIndex(p => p.uid === u.uid) + 1;

  if (pAvatar) pAvatar.innerHTML = renderAvatarHTML(u);
  if (pRank) pRank.textContent = `#${myRank > 0 ? myRank : '-'}`;
  if (pName) pName.textContent = u.name;
  if (pId) pId.textContent = `ID: ${u.studentId}`;
  if (pDept) pDept.textContent = u.department || "CUB Student";

  if (pPoints) pPoints.textContent = u.points;
  if (pMatches) pMatches.textContent = u.matchesPlayed || 0;
  if (pWins) pWins.textContent = u.wins || 0;
  if (pLosses) pLosses.textContent = u.losses || 0;

  const winRate = u.matchesPlayed > 0 
    ? Math.round((u.wins / u.matchesPlayed) * 100) 
    : 0;

  if (pWinrate) pWinrate.textContent = `${winRate}%`;
  if (pWinrateBar) pWinrateBar.style.width = `${winRate}%`;

  // Filter personal matches
  const myMatches = AppState.matches.filter(
    m => m.submitterUid === u.uid || m.opponentUid === u.uid
  ).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  if (pHistoryCount) {
    pHistoryCount.textContent = `${myMatches.length} match${myMatches.length === 1 ? '' : 'es'}`;
  }

  if (pHistoryContainer) {
    if (myMatches.length === 0) {
      pHistoryContainer.innerHTML = `
        <div class="empty-state-card">
          <div class="empty-icon">🎱</div>
          <h4>No Match Records</h4>
          <p>You haven't played any recorded 8-ball games yet. Go to 'Submit Match' to start.</p>
        </div>
      `;
    } else {
      pHistoryContainer.innerHTML = myMatches.map(m => {
        const isSubmitter = m.submitterUid === u.uid;
        const opponentName = isSubmitter ? m.opponentName : m.submitterName;
        const opponentStudId = isSubmitter ? m.opponentStudentId : m.submitterStudentId;
        const timeAgo = formatTimeAgo(new Date(m.createdAt));

        let outcomeBadge = "";
        if (m.status === "PENDING") {
          outcomeBadge = `<span class="my-match-badge pending">⏳ Pending Verification</span>`;
        } else if (m.status === "REJECTING") {
          outcomeBadge = `<span class="my-match-badge rejecting" data-countdown-profile="${m.id}">⏳ Rejecting (${formatCountdown(m.rejectExpiresAt)})</span>`;
        } else if (m.status === "REJECTED") {
          outcomeBadge = `<span class="my-match-badge lost">Disputed</span>`;
        } else {
          // Approved: check who won
          const didIWin = m.claimedWinnerUid === u.uid;
          outcomeBadge = didIWin 
            ? `<span class="my-match-badge won">Victory (+20 pts)</span>`
            : `<span class="my-match-badge lost">Defeat (-15 pts)</span>`;
        }

        return `
          <div class="my-match-row">
            <div class="my-match-info">
              <span class="my-match-opp">vs. ${escapeHtml(opponentName)}</span>
              <span class="my-match-sub">ID: ${escapeHtml(opponentStudId)} • ${timeAgo}</span>
            </div>
            ${outcomeBadge}
          </div>
        `;
      }).join("");
    }
  }
}

/**
 * Update Badges (Red notification counter on Approvals tab)
 */
function updateBadgeCounters() {
  const badgeElements = document.querySelectorAll(".approval-badge-count");
  if (!AppState.currentUser) {
    badgeElements.forEach(el => el.style.display = "none");
    return;
  }

  const pendingApprovalsCount = AppState.matches.filter(
    m => m.opponentUid === AppState.currentUser.uid && (m.status === "PENDING" || m.status === "REJECTING")
  ).length;

  badgeElements.forEach(el => {
    if (pendingApprovalsCount > 0) {
      el.textContent = pendingApprovalsCount;
      el.style.display = "inline-flex";
    } else {
      el.style.display = "none";
    }
  });
}

/**
 * Tab Navigation (Mobile Bottom Bar & Desktop Header)
 */
function switchTab(tabId) {
  AppState.activeTab = tabId;

  // View sections
  document.querySelectorAll(".view-section").forEach(sec => {
    sec.classList.remove("active");
  });
  const targetView = document.getElementById(`view-${tabId}`);
  if (targetView) targetView.classList.add("active");

  // Desktop nav buttons
  document.querySelectorAll(".desktop-nav .nav-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.tab === tabId);
  });

  // Mobile nav buttons
  document.querySelectorAll(".mobile-bottom-nav .m-nav-item").forEach(item => {
    item.classList.toggle("active", item.dataset.tab === tabId);
  });

  // Scroll to top of window smoothly
  window.scrollTo({ top: 0, behavior: "smooth" });

  // Re-render relevant view if needed
  if (tabId === "approvals") renderApprovals();
  if (tabId === "profile") renderProfile();
  if (tabId === "submit-match") renderSubmitMatchView();
  if (tabId === "leaderboard") renderLeaderboard();
}

/* ===================================================================
   Modals & Login Simulation
   =================================================================== */

function openLoginModal() {
  const modal = document.getElementById("modal-login");
  const picker = document.getElementById("mock-users-picker");

  if (picker) {
    picker.innerHTML = AppState.players.map(p => `
      <div class="mock-user-card" onclick="loginWithGoogle('${p.uid}')">
        <div class="mock-u-left">
          <div class="avatar-sm">${renderAvatarHTML(p)}</div>
          <div>
            <div class="mock-u-name">${escapeHtml(p.name)} ${AppState.currentUser?.uid === p.uid ? '(Active)' : ''}</div>
            <div class="mock-u-id">ID: ${escapeHtml(p.studentId)} • ${p.points} pts</div>
          </div>
        </div>
        <span class="btn-text-sm" style="color:var(--emerald-400)">Select ➔</span>
      </div>
    `).join("");
  }

  if (modal) modal.classList.remove("hidden");
}

let pendingOnboardingData = null;

function openOnboardingModal(userData) {
  pendingOnboardingData = userData;
  const modal = document.getElementById("modal-onboarding");
  const avatarEl = document.getElementById("onboard-google-avatar");
  const nameInput = document.getElementById("onboard-name");
  const idInput = document.getElementById("onboard-student-id");
  const deptInput = document.getElementById("onboard-dept");

  if (avatarEl) {
    avatarEl.innerHTML = userData.photoURL ? renderAvatarHTML(userData) : "👤";
  }
  if (nameInput) nameInput.value = userData.name || "";
  if (idInput) idInput.value = "";
  if (deptInput) deptInput.value = "";

  if (modal) modal.classList.remove("hidden");
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.classList.add("hidden");
}

window.closeOnboardingModal = function() {
  const modal = document.getElementById("modal-onboarding");
  if (modal) modal.classList.add("hidden");
  pendingOnboardingData = null;
};

window.backToLoginFromOnboarding = function() {
  console.log("Onboarding Back button clicked: returning to login modal.");
  const modal = document.getElementById("modal-onboarding");
  if (modal) modal.classList.add("hidden");
  pendingOnboardingData = null;
  openLoginModal();
};

/* ===================================================================
   Toast Notification System
   =================================================================== */

function showToast(message, type = "success") {
  const container = document.getElementById("toast-container");
  if (!container) return;

  const toast = document.createElement("div");
  toast.className = `toast ${type}`;

  const icon = type === "error" ? "❌" : (type === "warning" ? "⚠️" : "🎱");
  toast.innerHTML = `<span>${icon}</span> <span>${escapeHtml(message)}</span>`;

  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateY(10px)";
    toast.style.transition = "all 0.3s ease";
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

/* ===================================================================
   Helper Utilities
   =================================================================== */

function escapeHtml(str) {
  if (!str) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function renderAvatarHTML(user) {
  const initials = user?.avatar || (
    user?.name
      ? user.name.trim().split(/\s+/).map(n => n[0]).join("").substring(0, 2).toUpperCase()
      : "🎱"
  ) || "🎱";

  if (user?.photoURL) {
    const safeUrl = escapeHtml(user.photoURL);
    const safeAlt = escapeHtml(user.name || "Player Avatar");
    const safeInitials = escapeHtml(initials);
    return `<img src="${safeUrl}" alt="${safeAlt}" loading="lazy" referrerpolicy="no-referrer" data-initials="${safeInitials}" onerror="this.parentElement.textContent=this.dataset.initials || '🎱';">`;
  }

  return escapeHtml(initials);
}

function formatTimeAgo(date) {
  const seconds = Math.floor((new Date() - date) / 1000);
  if (seconds < 60) return "Just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/* ===================================================================
   Event Listeners & Bootstrap
   =================================================================== */

document.addEventListener("DOMContentLoaded", () => {
  // Initialize in-memory store
  initStore();

  // Navigation handlers (Desktop & Mobile)
  document.querySelectorAll("[data-tab]").forEach(el => {
    el.addEventListener("click", () => {
      switchTab(el.dataset.tab);
    });
  });

  // Approvals Sub-Tabs (Inbox vs Sent)
  document.querySelectorAll("[data-approval-view]").forEach(btn => {
    btn.addEventListener("click", () => {
      setApprovalsSubView(btn.dataset.approvalView);
    });
  });

  // Search in Leaderboard
  const searchInput = document.getElementById("leaderboard-search");
  const clearBtn = document.getElementById("search-clear-btn");

  if (searchInput) {
    searchInput.addEventListener("input", () => {
      if (clearBtn) clearBtn.classList.toggle("hidden", !searchInput.value);
      renderLeaderboard();
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      if (searchInput) {
        searchInput.value = "";
        clearBtn.classList.add("hidden");
        renderLeaderboard();
      }
    });
  }

  // Department quick-filter chips in Leaderboard
  const deptChipsContainer = document.getElementById("dept-filter-chips");
  if (deptChipsContainer) {
    deptChipsContainer.addEventListener("click", (e) => {
      const chip = e.target.closest(".dept-chip");
      if (!chip || !chip.dataset.dept) return;

      AppState.activeDept = chip.dataset.dept;
      deptChipsContainer.querySelectorAll(".dept-chip").forEach(btn => {
        btn.classList.toggle("active", btn === chip);
      });
      renderLeaderboard();
    });
  }

  // Header Login button
  document.getElementById("btn-open-login")?.addEventListener("click", openLoginModal);
  document.getElementById("btn-close-login")?.addEventListener("click", () => closeModal("modal-login"));
  document.getElementById("modal-onboarding")?.addEventListener("click", (e) => {
    if (e.target.id === "modal-onboarding") {
      window.closeOnboardingModal();
    }
  });

  // Simulate new Google sign-in
  document.getElementById("btn-simulate-new-google")?.addEventListener("click", () => {
    loginWithGoogle();
  });

  // Onboarding Form Submit
  document.getElementById("onboarding-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!pendingOnboardingData) return;

    const name = document.getElementById("onboard-name").value.trim();
    const studentId = document.getElementById("onboard-student-id").value.trim();
    const dept = document.getElementById("onboard-dept").value.trim();

    saveStudentProfile({
      uid: pendingOnboardingData.uid,
      email: pendingOnboardingData.email,
      photoURL: pendingOnboardingData.photoURL || null,
      name,
      studentId,
      department: dept
    });
  });

  // Submit Match Combobox Dropdown Logic
  const oppSearchInput = document.getElementById("opponent-search-input");
  const oppOptionsList = document.getElementById("opponent-options-list");
  const oppToggleBtn = document.getElementById("toggle-dropdown-btn");

  if (oppSearchInput) {
    oppSearchInput.addEventListener("focus", () => {
      renderOpponentsDropdown(oppSearchInput.value);
      oppOptionsList?.classList.remove("hidden");
    });

    oppSearchInput.addEventListener("input", () => {
      renderOpponentsDropdown(oppSearchInput.value);
      oppOptionsList?.classList.remove("hidden");
    });
  }

  if (oppToggleBtn) {
    oppToggleBtn.addEventListener("click", () => {
      oppOptionsList?.classList.toggle("hidden");
      if (!oppOptionsList?.classList.contains("hidden")) {
        renderOpponentsDropdown(oppSearchInput?.value || "");
      }
    });
  }

  // Delegated click for opponent list item
  if (oppOptionsList) {
    oppOptionsList.addEventListener("click", (e) => {
      const item = e.target.closest(".option-item");
      if (item && item.dataset.oppId) {
        selectOpponent({
          uid: item.dataset.oppId,
          name: item.dataset.oppName,
          studentId: item.dataset.oppStudid,
          avatar: item.dataset.oppAvatar,
          photoURL: item.dataset.oppPhotourl || null
        });
      }
    });
  }

  // Close dropdown when clicking outside
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#opponent-combobox")) {
      oppOptionsList?.classList.add("hidden");
    }
  });

  document.getElementById("btn-clear-opponent")?.addEventListener("click", clearSelectedOpponent);

  // Submit Match Form Handling
  const matchForm = document.getElementById("match-submit-form");
  if (matchForm) {
    matchForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const oppId = document.getElementById("selected-opponent-id-val").value;
      const outcome = matchForm.elements["matchOutcome"].value;
      const notes = document.getElementById("match-notes").value.trim();

      submitMatch({
        opponentId: oppId,
        matchOutcome: outcome,
        notes
      });
    });
  }

  // Profile Logout button
  document.getElementById("btn-profile-logout")?.addEventListener("click", () => {
    if (confirm("Are you sure you want to log out?")) {
      logoutUser();
    }
  });

  // Reset Demo Data
  document.getElementById("btn-reset-data")?.addEventListener("click", resetDemoData);

  // Initial Full Render & Start 1s Rejection Grace Period Timer
  renderApp();
  startRejectionTimer();
});

// Expose core functions for inline event triggers or console inspection
window.cub8Ball = {
  loginWithGoogle,
  saveStudentProfile,
  submitMatch,
  approveMatch,
  rejectMatch,
  undoRejectMatch,
  logoutUser,
  switchTab,
  openLoginModal
};

document.addEventListener("click", (e) => {
  if (e.target.closest("#btn-back-onboarding")) {
    document.getElementById("modal-onboarding").classList.add("hidden");
    pendingOnboardingData = null;
    if (typeof openLoginModal === "function") openLoginModal();
  }
});
