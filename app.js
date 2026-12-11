/**
 * ===================================================================
 * CUB 8-Ball - University 8-Ball Pool Ranking System
 * Real-Time Firebase Authentication + Cloud Firestore (ES Module CDN v13.4.0)
 * ===================================================================
 */

import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  query,
  orderBy,
  where,
  onSnapshot,
  runTransaction,
  writeBatch,
  increment,
  serverTimestamp,
  Timestamp
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";

// Firebase Project Configuration
const firebaseConfig = {

  apiKey: "AIzaSyDfwvsTFGSNxWHiR5Iu2bbf4EkYCi-BEbE",
  authDomain: "cub-8-ball.firebaseapp.com",
  projectId: "cub-8-ball",
  storageBucket: "cub-8-ball.firebasestorage.app",
  messagingSenderId: "979043121699",
  appId: "1:979043121699:web:c0137eac6077dc8a5d0f96"
};

// Initialize Firebase Services (with multi-tab persistent offline cache)
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
let db;
try {
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager()
    })
  });
} catch (persistenceErr) {
  console.warn("Firestore offline persistence unavailable, using default:", persistenceErr);
  db = getFirestore(app);
}
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

const SUPER_ADMIN_EMAIL = "safonebepari@gmail.com";
const FACULTY_ADMIN_EMAIL = "hasanuzzaman@cub.edu.bd";
const REJECT_GRACE_PERIOD_MS = 20 * 60 * 1000;

let rejectionTimerId = null;
let unsubscribeUsers = null;
let unsubscribeMatches = null;
const finalizingMatchIds = new Set();

let pendingOnboardingData = null;

// Global In-Memory Reactive State (synced via Firestore onSnapshot)
const AppState = {
  players: [],
  matches: [],
  authUser: null,
  currentUser: null,
  activeTab: "leaderboard",
  activeDept: "ALL",
  highlightedStatsDept: null,
  usersLoaded: false,
  matchesLoaded: false
};

/* ===================================================================
   Role & Normalization Helpers
   =================================================================== */

function getCurrentEmail() {
  return (AppState.currentUser?.email || AppState.authUser?.email || "").toLowerCase();
}

function isSuperAdmin() {
  return getCurrentEmail() === SUPER_ADMIN_EMAIL;
}

function isFacultyAdmin() {
  return getCurrentEmail() === FACULTY_ADMIN_EMAIL;
}

function isStudentAdmin() {
  return !isSuperAdmin() && !isFacultyAdmin() && Boolean(AppState.currentUser?.isStudentAdmin === true);
}

function isFullAdmin() {
  return isSuperAdmin() || isFacultyAdmin();
}

function isAnyAdmin() {
  return isFullAdmin() || isStudentAdmin();
}

// Legacy alias kept for full-admin checks (Force Approve, Match Delete, Ban, Season Reset)
function isAdmin() {
  return isFullAdmin();
}

function isPlayerAccount(user) {
  if (!user) return false;
  const email = (user.email || "").toLowerCase();
  if (email === FACULTY_ADMIN_EMAIL) return false;
  if (user.isPlayer === false) return false;
  if (user.role === "faculty") return false;
  return true;
}

function canManagePointsFor(targetPlayer) {
  if (!targetPlayer) return false;
  const targetEmail = (targetPlayer.email || "").toLowerCase();
  if (isSuperAdmin()) return true;
  if (isFacultyAdmin()) return targetEmail !== SUPER_ADMIN_EMAIL;
  if (isStudentAdmin()) {
    return targetEmail !== SUPER_ADMIN_EMAIL &&
      targetEmail !== FACULTY_ADMIN_EMAIL &&
      isPlayerAccount(targetPlayer);
  }
  return false;
}

function canModerateAccount(targetPlayer) {
  if (!targetPlayer || !isFullAdmin()) return false;
  const targetEmail = (targetPlayer.email || "").toLowerCase();
  if (isFacultyAdmin() && targetEmail === SUPER_ADMIN_EMAIL) return false;
  return true;
}

function isCurrentUserBanned() {
  return Boolean(AppState.currentUser?.isBanned === true);
}

function toMillis(ts) {
  if (!ts) return Date.now();
  if (typeof ts === "number") return ts;
  if (typeof ts.toMillis === "function") return ts.toMillis();
  if (typeof ts.toDate === "function") return ts.toDate().getTime();
  const parsed = new Date(ts).getTime();
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

function toDateObj(ts) {
  return new Date(toMillis(ts));
}

function normalizeMatchStatus(status) {
  return (status || "pending").toLowerCase();
}

function isApprovedMatchStatus(status) {
  const st = normalizeMatchStatus(status);
  return st === "approved" || st === "verified";
}

function getSubmitterId(match) {
  return match.submittedBy || match.submitterUid;
}

function getOpponentId(match) {
  return match.opponentId || match.opponentUid;
}

function getWinnerId(match) {
  return match.winnerId || match.claimedWinnerUid;
}

function getLoserId(match) {
  if (match.loserId) return match.loserId;
  const winnerId = getWinnerId(match);
  const subId = getSubmitterId(match);
  const oppId = getOpponentId(match);
  return winnerId === subId ? oppId : subId;
}

function getPlayerById(uid) {
  return AppState.players.find(p => p.uid === uid) || null;
}

function getMatchesPlayed(player) {
  if (typeof player?.matchesPlayed === "number") return player.matchesPlayed;
  return (player?.wins || 0) + (player?.losses || 0);
}

/* ===================================================================
   Offline-First Local Cache & Incremental Delta Sync
   =================================================================== */

const CUB8_CACHE_KEY = "cub8_cache_v1";
const CUB8_USERS_SYNC_KEY = "cub8_last_users_sync";
const CUB8_MATCHES_SYNC_KEY = "cub8_last_matches_sync";
const CUB8_LAST_UID_KEY = "cub8_last_uid";

function serializeDocForCache(obj) {
  if (!obj || typeof obj !== "object") return obj;
  const out = {};
  for (const [key, val] of Object.entries(obj)) {
    if (val && typeof val === "object" && typeof val.toMillis === "function") {
      out[key] = val.toMillis();
    } else if (val && typeof val === "object" && typeof val.toDate === "function") {
      out[key] = val.toDate().getTime();
    } else {
      out[key] = val;
    }
  }
  return out;
}

function readLocalSyncCache() {
  try {
    const raw = localStorage.getItem(CUB8_CACHE_KEY);
    if (!raw) return { users: {}, matches: {} };
    const parsed = JSON.parse(raw);
    return {
      users: parsed?.users && typeof parsed.users === "object" ? parsed.users : {},
      matches: parsed?.matches && typeof parsed.matches === "object" ? parsed.matches : {}
    };
  } catch (err) {
    console.warn("Failed to read local cache:", err);
    return { users: {}, matches: {} };
  }
}

function writeLocalSyncCache(cache) {
  try {
    localStorage.setItem(CUB8_CACHE_KEY, JSON.stringify(cache));
  } catch (err) {
    console.warn("Failed to write local cache:", err);
  }
}

function clearLocalSyncCache() {
  try {
    localStorage.removeItem(CUB8_CACHE_KEY);
    localStorage.removeItem(CUB8_USERS_SYNC_KEY);
    localStorage.removeItem(CUB8_MATCHES_SYNC_KEY);
  } catch (err) {
    console.warn("Failed to clear local cache:", err);
  }
}

function normalizeUserRecord(uid, data) {
  return {
    uid,
    ...data,
    isBanned: Boolean(data.isBanned),
    isStudentAdmin: Boolean(data.isStudentAdmin),
    points: typeof data.points === "number" ? data.points : 1000,
    wins: data.wins || 0,
    losses: data.losses || 0,
    matchesPlayed: typeof data.matchesPlayed === "number" ? data.matchesPlayed : (data.wins || 0) + (data.losses || 0)
  };
}

function rebuildStateFromCache(cache) {
  const usersMap = cache?.users || {};
  const matchesMap = cache?.matches || {};

  AppState.players = Object.entries(usersMap)
    .map(([uid, data]) => normalizeUserRecord(uid, data))
    .sort((a, b) => (b.points || 0) - (a.points || 0));

  AppState.matches = Object.entries(matchesMap)
    .map(([id, data]) => ({ id, ...data }))
    .sort((a, b) => toMillis(b.createdAt || b.approvedAt) - toMillis(a.createdAt || a.approvedAt));

  if (Object.keys(usersMap).length > 0) AppState.usersLoaded = true;
  if (Object.keys(matchesMap).length > 0 || localStorage.getItem(CUB8_MATCHES_SYNC_KEY)) {
    AppState.matchesLoaded = true;
  }

  const targetUid = AppState.authUser?.uid || (() => {
    try { return localStorage.getItem(CUB8_LAST_UID_KEY); } catch { return null; }
  })();

  if (targetUid) {
    const matched = AppState.players.find(p => p.uid === targetUid);
    if (matched) {
      AppState.currentUser = matched;
    } else if (AppState.authUser && AppState.currentUser?.uid === AppState.authUser.uid) {
      AppState.currentUser = null;
    }
  }
}

function hydrateFromLocalCache() {
  const cache = readLocalSyncCache();
  const hasUsers = Object.keys(cache.users).length > 0;
  const hasMatches = Object.keys(cache.matches).length > 0;
  if (!hasUsers && !hasMatches) return false;

  rebuildStateFromCache(cache);
  return true;
}

function removeCachedDocs({ userIds = [], matchIds = [] } = {}) {
  const cache = readLocalSyncCache();
  let changed = false;
  userIds.forEach(uid => {
    if (cache.users[uid]) {
      delete cache.users[uid];
      changed = true;
    }
  });
  matchIds.forEach(mid => {
    if (cache.matches[mid]) {
      delete cache.matches[mid];
      changed = true;
    }
  });
  if (changed) {
    writeLocalSyncCache(cache);
    rebuildStateFromCache(cache);
    renderApp();
  }
}

function updateOfflineIndicator() {
  const pill = document.getElementById("offline-status-pill");
  if (!pill) return;
  pill.classList.toggle("hidden", navigator.onLine !== false);
}

function requireOnline(actionLabel = "perform this action") {
  if (navigator.onLine === false) {
    showToast(`Offline Mode: Reconnect to the internet to ${actionLabel}.`, "warning");
    return false;
  }
  return true;
}

function stopFirestoreListeners() {
  if (unsubscribeUsers) {
    unsubscribeUsers();
    unsubscribeUsers = null;
  }
  if (unsubscribeMatches) {
    unsubscribeMatches();
    unsubscribeMatches = null;
  }
}

function attachIncrementalUsersListener(sinceMs) {
  if (unsubscribeUsers) {
    unsubscribeUsers();
    unsubscribeUsers = null;
  }
  const q = query(collection(db, "users"), where("updatedAt", ">", Timestamp.fromMillis(sinceMs)));
  unsubscribeUsers = onSnapshot(
    q,
    (snapshot) => {
      if (snapshot.empty) return;
      const cache = readLocalSyncCache();
      let maxUpdated = sinceMs;
      snapshot.docChanges().forEach(change => {
        if (change.type === "removed") {
          delete cache.users[change.doc.id];
        } else {
          const serialized = serializeDocForCache(change.doc.data());
          cache.users[change.doc.id] = serialized;
          if (typeof serialized.updatedAt === "number" && serialized.updatedAt > maxUpdated) {
            maxUpdated = serialized.updatedAt;
          }
        }
      });
      localStorage.setItem(CUB8_USERS_SYNC_KEY, String(Math.max(maxUpdated, Date.now())));
      writeLocalSyncCache(cache);
      rebuildStateFromCache(cache);
      AppState.usersLoaded = true;
      renderApp();
    },
    (error) => {
      console.error("Firestore incremental users listener error:", error);
    }
  );
}

function attachIncrementalMatchesListener(sinceMs) {
  if (unsubscribeMatches) {
    unsubscribeMatches();
    unsubscribeMatches = null;
  }
  const q = query(collection(db, "matches"), where("updatedAt", ">", Timestamp.fromMillis(sinceMs)));
  unsubscribeMatches = onSnapshot(
    q,
    (snapshot) => {
      if (snapshot.empty) return;
      const cache = readLocalSyncCache();
      let maxUpdated = sinceMs;
      snapshot.docChanges().forEach(change => {
        if (change.type === "removed") {
          delete cache.matches[change.doc.id];
        } else {
          const serialized = serializeDocForCache(change.doc.data());
          cache.matches[change.doc.id] = serialized;
          if (typeof serialized.updatedAt === "number" && serialized.updatedAt > maxUpdated) {
            maxUpdated = serialized.updatedAt;
          }
        }
      });
      localStorage.setItem(CUB8_MATCHES_SYNC_KEY, String(Math.max(maxUpdated, Date.now())));
      writeLocalSyncCache(cache);
      rebuildStateFromCache(cache);
      AppState.matchesLoaded = true;
      finalizeExpiredRejections();
      renderApp();
    },
    (error) => {
      console.error("Firestore incremental matches listener error:", error);
    }
  );
}

async function startFirestoreListeners(forceFullSync = false) {
  if (navigator.onLine === false) {
    updateOfflineIndicator();
    return;
  }

  if (forceFullSync) {
    stopFirestoreListeners();
  }

  // 1. Users Incremental Delta Sync
  if (!unsubscribeUsers) {
    const cache = readLocalSyncCache();
    const lastUsersSync = Number(localStorage.getItem(CUB8_USERS_SYNC_KEY) || "0");
    const hasCachedUsers = Object.keys(cache.users).length > 0 && lastUsersSync > 0 && !forceFullSync;

    if (hasCachedUsers) {
      attachIncrementalUsersListener(lastUsersSync);
    } else {
      try {
        const snap = await getDocs(collection(db, "users"));
        const freshCache = readLocalSyncCache();
        freshCache.users = {};
        snap.docs.forEach(docSnap => {
          freshCache.users[docSnap.id] = serializeDocForCache(docSnap.data());
        });
        const syncNow = Date.now();
        localStorage.setItem(CUB8_USERS_SYNC_KEY, String(syncNow));
        writeLocalSyncCache(freshCache);
        rebuildStateFromCache(freshCache);
        AppState.usersLoaded = true;
        renderApp();
        attachIncrementalUsersListener(syncNow);
      } catch (error) {
        console.error("Firestore initial users sync error:", error);
        if (!AppState.usersLoaded) {
          showToast("Unable to sync leaderboard right now.", "error");
        }
      }
    }
  }

  // 2. Matches Incremental Delta Sync
  if (!unsubscribeMatches) {
    const cache = readLocalSyncCache();
    const lastMatchesSync = Number(localStorage.getItem(CUB8_MATCHES_SYNC_KEY) || "0");
    const hasCachedMatches = lastMatchesSync > 0 && !forceFullSync;

    if (hasCachedMatches) {
      attachIncrementalMatchesListener(lastMatchesSync);
    } else {
      try {
        const snap = await getDocs(collection(db, "matches"));
        const freshCache = readLocalSyncCache();
        freshCache.matches = {};
        snap.docs.forEach(docSnap => {
          freshCache.matches[docSnap.id] = serializeDocForCache(docSnap.data());
        });
        const syncNow = Date.now();
        localStorage.setItem(CUB8_MATCHES_SYNC_KEY, String(syncNow));
        writeLocalSyncCache(freshCache);
        rebuildStateFromCache(freshCache);
        AppState.matchesLoaded = true;
        finalizeExpiredRejections();
        renderApp();
        attachIncrementalMatchesListener(syncNow);
      } catch (error) {
        console.error("Firestore initial matches sync error:", error);
        if (!AppState.matchesLoaded) {
          showToast("Unable to sync match feed right now.", "error");
        }
      }
    }
  }
}

/* ===================================================================
   Firebase Authentication & Student Onboarding
   =================================================================== */

function initAuthListener() {
  onAuthStateChanged(auth, async (fbUser) => {
    AppState.authUser = fbUser;

    if (!fbUser) {
      AppState.currentUser = null;
      pendingOnboardingData = null;
      try { localStorage.removeItem(CUB8_LAST_UID_KEY); } catch {}
      closeModal("modal-onboarding");
      if (AppState.activeTab === "admin") {
        switchTab("leaderboard");
      } else {
        renderApp();
      }
      return;
    }

    try { localStorage.setItem(CUB8_LAST_UID_KEY, fbUser.uid); } catch {}

    try {
      const userRef = doc(db, "users", fbUser.uid);
      const userSnap = await getDoc(userRef);
      const userEmail = (fbUser.email || "").toLowerCase();

      // Frictionless Faculty Proctor Login (bypasses student onboarding completely)
      if (userEmail === FACULTY_ADMIN_EMAIL) {
        const facultyProfile = {
          uid: fbUser.uid,
          name: fbUser.displayName || "Dr. Hasanuzzaman",
          email: FACULTY_ADMIN_EMAIL,
          photoURL: fbUser.photoURL || null,
          role: "faculty",
          isPlayer: false,
          isBanned: false,
          isStudentAdmin: false,
          department: "Head of CSE • Proctor",
          avatar: "HZ"
        };

        if (!userSnap.exists()) {
          await setDoc(userRef, {
            ...facultyProfile,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
          });
        } else {
          const existing = userSnap.data();
          const syncUpdates = {};
          if (existing.role !== "faculty") syncUpdates.role = "faculty";
          if (existing.isPlayer !== false) syncUpdates.isPlayer = false;
          if (fbUser.photoURL && existing.photoURL !== fbUser.photoURL) syncUpdates.photoURL = fbUser.photoURL;
          if (Object.keys(syncUpdates).length > 0) {
            syncUpdates.updatedAt = serverTimestamp();
            await updateDoc(userRef, syncUpdates).catch(err => console.warn("Faculty sync skipped:", err));
          }
        }

        AppState.currentUser = facultyProfile;
        closeModal("modal-login");
        closeModal("modal-onboarding");
        renderApp();
        return;
      }

      if (userSnap.exists()) {
        const data = userSnap.data();
        const expectedRole = userEmail === SUPER_ADMIN_EMAIL ? "admin" : (data.role || "player");

        // Sync latest Google photoURL / role / default isBanned if missing
        const updates = {};
        if (fbUser.photoURL && data.photoURL !== fbUser.photoURL) {
          updates.photoURL = fbUser.photoURL;
        }
        if (userEmail === SUPER_ADMIN_EMAIL && data.role !== "admin") {
          updates.role = "admin";
        }
        if (typeof data.isBanned !== "boolean") {
          updates.isBanned = false;
        }
        if (Object.keys(updates).length > 0) {
          updates.updatedAt = serverTimestamp();
          updateDoc(userRef, updates).catch(err => console.warn("Profile metadata sync skipped:", err));
        }

        AppState.currentUser = {
          uid: userSnap.id,
          ...data,
          isBanned: Boolean(data.isBanned),
          isStudentAdmin: Boolean(data.isStudentAdmin),
          photoURL: fbUser.photoURL || data.photoURL || null,
          role: expectedRole
        };

        closeModal("modal-login");
        closeModal("modal-onboarding");
        renderApp();
      } else {
        // First-time Google sign-in -> show lightweight onboarding modal
        AppState.currentUser = null;
        closeModal("modal-login");
        openOnboardingModal({
          uid: fbUser.uid,
          email: fbUser.email || "",
          name: fbUser.displayName || "",
          photoURL: fbUser.photoURL || null
        });
        renderApp();
      }
    } catch (err) {
      console.error("Auth profile lookup failed:", err);
      showToast("Error loading your student profile. Please try again.", "error");
    }
  });
}

async function signInWithGoogle() {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    const fbUser = result.user;
    closeModal("modal-login");

    // Check if returning user (or Faculty Proctor) so we can greet them right away
    const fbEmail = (fbUser.email || "").toLowerCase();
    if (fbEmail === FACULTY_ADMIN_EMAIL) {
      showToast(`Welcome, ${fbUser.displayName || "Faculty Proctor"}!`, "success");
    } else {
      const userSnap = await getDoc(doc(db, "users", fbUser.uid));
      if (userSnap.exists()) {
        showToast(`Welcome back, ${userSnap.data().name || fbUser.displayName || "Player"}!`, "success");
      }
    }
    return fbUser;
  } catch (err) {
    console.error("Google Sign-In error:", err);
    if (err.code === "auth/popup-closed-by-user" || err.code === "auth/cancelled-popup-request") {
      showToast("Google sign-in cancelled.", "info");
    } else if (err.code === "auth/popup-blocked") {
      showToast("Pop-up blocked by browser. Please allow pop-ups to sign in with Google.", "error");
    } else {
      showToast(`Sign-in failed: ${err.message}`, "error");
    }
    return null;
  }
}

function formatStudentId(rawValue) {
  const digits = String(rawValue || "").replace(/\D/g, "").slice(0, 9);
  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
}

async function saveStudentProfile(profileData) {
  const { uid, email, name, studentId, department, photoURL } = profileData;

  if (!auth.currentUser || auth.currentUser.uid !== uid) {
    showToast("Authentication session expired. Please sign in again.", "error");
    return false;
  }

  const normalizedId = formatStudentId(studentId);
  if (!/^[0-9]{3}-[0-9]{3}-[0-9]{1,3}$/.test(normalizedId)) {
    showToast("Please enter a valid CUB Student ID (e.g. 261-115-01 or 261-115-001).", "error");
    return false;
  }

  // Check duplicate Student ID across current players and Firestore
  const localDup = AppState.players.find(
    p => (p.studentId || "").trim().toLowerCase() === normalizedId.toLowerCase() && p.uid !== uid
  );
  if (localDup) {
    showToast(`Student ID ${normalizedId} is already registered to ${localDup.name}!`, "error");
    return false;
  }

  const saveBtn = document.getElementById("btn-save-onboarding");
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = "Creating Profile...";
  }

  try {
    const dupQuery = query(collection(db, "users"), where("studentId", "==", normalizedId));
    const dupSnap = await getDocs(dupQuery);
    const conflictingDoc = dupSnap.docs.find(d => d.id !== uid);
    if (conflictingDoc) {
      showToast(`Student ID ${normalizedId} is already registered!`, "error");
      return false;
    }

    const initials = name.trim().split(/\s+/).map(n => n[0]).join("").substring(0, 2).toUpperCase() || "8B";
    const userRole = (email || "").toLowerCase() === SUPER_ADMIN_EMAIL ? "admin" : "player";

    const newUserDoc = {
      uid,
      name: name.trim(),
      studentId: normalizedId,
      department,
      points: 1000,
      wins: 0,
      losses: 0,
      matchesPlayed: 0,
      isPlayer: true,
      isBanned: false,
      isStudentAdmin: false,
      photoURL: photoURL || null,
      email,
      role: userRole,
      avatar: initials,
      profileLocked: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    };

    await setDoc(doc(db, "users", uid), newUserDoc);

    AppState.currentUser = {
      ...newUserDoc,
      createdAt: new Date().toISOString()
    };
    pendingOnboardingData = null;

    closeModal("modal-onboarding");
    renderApp();
    showToast(`Profile created! Welcome to CUB 8-Ball, ${newUserDoc.name}!`, "success");
    return true;
  } catch (err) {
    console.error("Failed to save student profile:", err);
    showToast("Could not save profile. Please check your connection and try again.", "error");
    return false;
  } finally {
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = "Complete Registration & Play";
    }
  }
}

async function logoutUser() {
  try {
    await signOut(auth);
    AppState.currentUser = null;
    AppState.authUser = null;
    if (AppState.activeTab === "admin") {
      switchTab("leaderboard");
    } else {
      renderApp();
    }
    showToast("You have been signed out.", "info");
  } catch (err) {
    console.error("Sign out error:", err);
    showToast("Failed to sign out. Please try again.", "error");
  }
}

/* ===================================================================
   Match Submission & Peer-to-Peer Verification (Firestore)
   =================================================================== */

async function submitMatch(matchData) {
  const { opponentId, matchOutcome, notes } = matchData;

  if (!requireOnline("submit a match")) return false;

  if (!AppState.currentUser) {
    showToast("Please sign in with Google before submitting a match.", "error");
    openLoginModal();
    return false;
  }

  if (isCurrentUserBanned()) {
    showToast("Account Suspended by Admin. Contact the CUB 8-Ball Admin to appeal.", "error");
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

  const opponent = getPlayerById(opponentId);
  if (!opponent || opponent.isBanned === true || !isPlayerAccount(opponent)) {
    showToast("Selected opponent is unavailable.", "error");
    return false;
  }

  const winner = matchOutcome === "I_WON" ? AppState.currentUser : opponent;
  const loser = matchOutcome === "I_WON" ? opponent : AppState.currentUser;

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

  try {
    const newMatchPayload = {
      winnerId: winner.uid,
      loserId: loser.uid,
      opponentId: opponent.uid,
      submittedBy: AppState.currentUser.uid,
      status: "pending",
      winnerDelta: 20,
      loserDelta: -15,
      pointsDelta: 20,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      // Denormalized display metadata
      submitterName: AppState.currentUser.name,
      submitterStudentId: AppState.currentUser.studentId,
      opponentName: opponent.name,
      opponentStudentId: opponent.studentId,
      winnerName: winner.name,
      loserName: loser.name,
      notes: notes || "Friendly campus game",
      approvedAt: null
    };

    await addDoc(collection(db, "matches"), newMatchPayload);

    showToast(`Match sent to ${opponent.name} for approval!`, "success");

    const form = document.getElementById("match-submit-form");
    if (form) form.reset();
    clearSelectedOpponent();

    updateBadgeCounters();
    switchTab("approvals");
    setApprovalsSubView("sent");
    return true;
  } catch (err) {
    console.error("Failed to submit match:", err);
    showToast("Failed to submit match. Please try again.", "error");
    return false;
  } finally {
    if (submitBtn) {
      submitBtn.classList.remove("is-submitting");
      submitBtn.disabled = false;
      submitBtn.innerHTML = originalBtnHTML;
    }
  }
}

/**
 * Approve Match via Firestore Transaction
 * Winner: +20 points, +1 win (+1 matchesPlayed)
 * Loser: +1 loss (+1 matchesPlayed)
 */
async function approveMatch(matchId) {
  if (!requireOnline("approve a match")) return false;

  if (!AppState.currentUser) {
    showToast("Please sign in with Google to approve matches.", "error");
    openLoginModal();
    return false;
  }

  if (isCurrentUserBanned()) {
    showToast("Account Suspended by Admin. Contact the CUB 8-Ball Admin to appeal.", "error");
    return false;
  }

  const localMatch = AppState.matches.find(m => m.id === matchId);
  if (!localMatch) {
    showToast("Match record not found.", "error");
    return false;
  }

  const opponentId = getOpponentId(localMatch);
  if (opponentId !== AppState.currentUser.uid && !isAdmin()) {
    showToast("Only the opposing player can verify this match.", "error");
    return false;
  }

  try {
    await runTransaction(db, async (transaction) => {
      const matchRef = doc(db, "matches", matchId);
      const matchSnap = await transaction.get(matchRef);

      if (!matchSnap.exists()) {
        throw new Error("Match record no longer exists.");
      }

      const data = matchSnap.data();
      const status = normalizeMatchStatus(data.status);
      if (status !== "pending") {
        throw new Error(`Match is already ${status}.`);
      }

      const winnerId = getWinnerId(data);
      const loserId = getLoserId(data);
      const winnerRef = doc(db, "users", winnerId);
      const loserRef = doc(db, "users", loserId);

      // Firestore transactions require all reads before writes
      const winnerSnap = await transaction.get(winnerRef);
      const loserSnap = await transaction.get(loserRef);

      transaction.update(matchRef, {
        status: "approved",
        winnerDelta: 20,
        loserDelta: -15,
        pointsDelta: 20,
        approvedAt: serverTimestamp(),
        approvedBy: AppState.currentUser.uid,
        updatedAt: serverTimestamp()
      });

      if (winnerSnap.exists()) {
        transaction.update(winnerRef, {
          points: increment(20),
          wins: increment(1),
          matchesPlayed: increment(1),
          updatedAt: serverTimestamp()
        });
      }

      if (loserSnap.exists()) {
        const lData = loserSnap.data();
        const currentLoserPts = typeof lData.points === "number" ? lData.points : 1000;
        transaction.update(loserRef, {
          points: Math.max(0, currentLoserPts - 15),
          losses: increment(1),
          matchesPlayed: increment(1),
          updatedAt: serverTimestamp()
        });
      }
    });

    showToast("Match approved! Win: +20 pts • Loss: -15 pts.", "success");
    return true;
  } catch (err) {
    console.error("Approve match transaction failed:", err);
    showToast(err.message || "Could not approve match.", "error");
    return false;
  }
}

/**
 * Reject Match with 20-Minute Undo Grace Period
 */
async function rejectMatch(matchId) {
  if (!requireOnline("dispute a match")) return false;

  if (!AppState.currentUser) {
    showToast("Please sign in with Google first.", "error");
    openLoginModal();
    return false;
  }

  if (isCurrentUserBanned()) {
    showToast("Account Suspended by Admin. Contact the CUB 8-Ball Admin to appeal.", "error");
    return false;
  }

  const match = AppState.matches.find(m => m.id === matchId);
  if (!match) return false;

  if (getOpponentId(match) !== AppState.currentUser.uid) {
    showToast("Only the opposing player can reject this match.", "error");
    return false;
  }

  if (normalizeMatchStatus(match.status) !== "pending") {
    showToast(`Match is already ${normalizeMatchStatus(match.status)}.`, "warning");
    return false;
  }

  try {
    await updateDoc(doc(db, "matches", matchId), {
      status: "rejecting",
      rejectExpiresAt: Date.now() + REJECT_GRACE_PERIOD_MS,
      rejectedBy: AppState.currentUser.uid,
      updatedAt: serverTimestamp()
    });
    showToast("Match marked for rejection. You have 20 minutes to undo.", "warning");
    return true;
  } catch (err) {
    console.error("Reject match failed:", err);
    showToast("Failed to dispute match. Please try again.", "error");
    return false;
  }
}

/**
 * Undo Match Rejection within 20-Minute Grace Period
 */
async function undoRejectMatch(matchId) {
  if (!requireOnline("undo a rejection")) return false;

  if (!AppState.currentUser) {
    showToast("Please sign in with Google first.", "error");
    openLoginModal();
    return false;
  }

  if (isCurrentUserBanned()) {
    showToast("Account Suspended by Admin. Contact the CUB 8-Ball Admin to appeal.", "error");
    return false;
  }

  const match = AppState.matches.find(m => m.id === matchId);
  if (!match) return false;

  if (getOpponentId(match) !== AppState.currentUser.uid) {
    showToast("Only the opposing player can undo this rejection.", "error");
    return false;
  }

  if (normalizeMatchStatus(match.status) !== "rejecting") {
    showToast("This match is no longer in the undo grace period.", "warning");
    return false;
  }

  if (match.rejectExpiresAt && Date.now() >= match.rejectExpiresAt) {
    finalizeExpiredRejections();
    showToast("The 20-minute grace period has already expired.", "error");
    return false;
  }

  try {
    await updateDoc(doc(db, "matches", matchId), {
      status: "pending",
      rejectExpiresAt: deleteField(),
      rejectedBy: deleteField(),
      updatedAt: serverTimestamp()
    });
    showToast("Rejection undone! Match restored to pending approval.", "success");
    return true;
  } catch (err) {
    console.error("Undo reject failed:", err);
    showToast("Failed to undo rejection.", "error");
    return false;
  }
}

function finalizeExpiredRejections() {
  if (!AppState.currentUser || navigator.onLine === false) return false;

  const now = Date.now();
  let triggered = false;

  AppState.matches.forEach(match => {
    const status = normalizeMatchStatus(match.status);
    const canFinalize = getOpponentId(match) === AppState.currentUser.uid || isAdmin();
    if (
      canFinalize &&
      status === "rejecting" &&
      (!match.rejectExpiresAt || now >= match.rejectExpiresAt) &&
      !finalizingMatchIds.has(match.id)
    ) {
      finalizingMatchIds.add(match.id);
      triggered = true;

      updateDoc(doc(db, "matches", match.id), {
        status: "rejected",
        rejectedAt: serverTimestamp(),
        rejectExpiresAt: deleteField(),
        updatedAt: serverTimestamp()
      })
        .then(() => {
          showToast("20-minute grace period expired. Disputed match finalized as rejected.", "warning");
        })
        .catch(err => console.error("Failed finalizing expired rejection:", err))
        .finally(() => {
          finalizingMatchIds.delete(match.id);
        });
    }
  });

  return triggered;
}

function formatCountdown(expiresAt) {
  const remainingMs = Math.max(0, (expiresAt || 0) - Date.now());
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function updateLiveCountdowns() {
  finalizeExpiredRejections();

  AppState.matches.forEach(match => {
    if (normalizeMatchStatus(match.status) !== "rejecting") return;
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

/* ===================================================================
   Protected Admin Actions (safonebepari@gmail.com only)
   =================================================================== */

async function adminForceApprove(matchId) {
  if (!requireOnline("force-approve a match")) return false;
  if (!isAdmin()) {
    showToast("Access denied: Admin privileges required.", "error");
    return false;
  }

  try {
    await runTransaction(db, async (transaction) => {
      const matchRef = doc(db, "matches", matchId);
      const matchSnap = await transaction.get(matchRef);

      if (!matchSnap.exists()) {
        throw new Error("Match record not found.");
      }

      const data = matchSnap.data();
      const status = normalizeMatchStatus(data.status);
      if (status !== "pending" && status !== "rejecting") {
        throw new Error(`Match is already ${status}.`);
      }

      const winnerId = getWinnerId(data);
      const loserId = getLoserId(data);
      const winnerRef = doc(db, "users", winnerId);
      const loserRef = doc(db, "users", loserId);

      const winnerSnap = await transaction.get(winnerRef);
      const loserSnap = await transaction.get(loserRef);

      transaction.update(matchRef, {
        status: "approved",
        winnerDelta: 20,
        loserDelta: -15,
        pointsDelta: 20,
        approvedAt: serverTimestamp(),
        approvedBy: AppState.currentUser.uid,
        forceApproved: true,
        rejectExpiresAt: deleteField(),
        updatedAt: serverTimestamp()
      });

      if (winnerSnap.exists()) {
        transaction.update(winnerRef, {
          points: increment(20),
          wins: increment(1),
          matchesPlayed: increment(1),
          updatedAt: serverTimestamp()
        });
      }

      if (loserSnap.exists()) {
        const lData = loserSnap.data();
        const currentLoserPts = typeof lData.points === "number" ? lData.points : 1000;
        transaction.update(loserRef, {
          points: Math.max(0, currentLoserPts - 15),
          losses: increment(1),
          matchesPlayed: increment(1),
          updatedAt: serverTimestamp()
        });
      }
    });

    showToast("Match force-approved! Win: +20 pts • Loss: -15 pts.", "success");
    return true;
  } catch (err) {
    console.error("Admin force-approve failed:", err);
    showToast(err.message || "Failed to force-approve match.", "error");
    return false;
  }
}

async function adminDeleteMatch(matchId) {
  if (!requireOnline("delete a match")) return false;
  if (!isAdmin()) {
    showToast("Access denied: Admin privileges required.", "error");
    return false;
  }

  if (!confirm("Delete this match document ONLY? (Player points and win/loss stats will remain unchanged.)")) {
    return false;
  }

  try {
    await deleteDoc(doc(db, "matches", matchId));
    removeCachedDocs({ matchIds: [matchId] });
    showToast("Match entry deleted (stats unchanged).", "info");
    return true;
  } catch (err) {
    console.error("Admin delete match failed:", err);
    showToast("Failed to delete match.", "error");
    return false;
  }
}

async function executeDeleteAndRevert(matchId) {
  if (!requireOnline("revert a match")) return false;
  try {
    await runTransaction(db, async (transaction) => {
      const matchRef = doc(db, "matches", matchId);
      const matchSnap = await transaction.get(matchRef);

      if (!matchSnap.exists()) {
        throw new Error("Match record no longer exists.");
      }

      const data = matchSnap.data();

      if (isApprovedMatchStatus(data.status)) {
        const winnerId = getWinnerId(data);
        const loserId = getLoserId(data);
        const winnerRef = doc(db, "users", winnerId);
        const loserRef = doc(db, "users", loserId);

        // Firestore transactions require all reads before writes
        const winnerSnap = await transaction.get(winnerRef);
        const loserSnap = await transaction.get(loserRef);

        const winRevert = typeof data.winnerDelta === "number" ? Math.abs(data.winnerDelta) : 20;
        const loseRestore = typeof data.loserDelta === "number" ? Math.abs(data.loserDelta) : 15;

        if (winnerSnap.exists()) {
          const wData = winnerSnap.data();
          const wPlayed = typeof wData.matchesPlayed === "number"
            ? wData.matchesPlayed
            : (wData.wins || 0) + (wData.losses || 0);
          transaction.update(winnerRef, {
            points: Math.max(0, (typeof wData.points === "number" ? wData.points : 1000) - winRevert),
            wins: Math.max(0, (wData.wins || 0) - 1),
            matchesPlayed: Math.max(0, wPlayed - 1),
            updatedAt: serverTimestamp()
          });
        }

        if (loserSnap.exists()) {
          const lData = loserSnap.data();
          const lPlayed = typeof lData.matchesPlayed === "number"
            ? lData.matchesPlayed
            : (lData.wins || 0) + (lData.losses || 0);
          transaction.update(loserRef, {
            points: (typeof lData.points === "number" ? lData.points : 1000) + loseRestore,
            losses: Math.max(0, (lData.losses || 0) - 1),
            matchesPlayed: Math.max(0, lPlayed - 1),
            updatedAt: serverTimestamp()
          });
        }
      }

      transaction.delete(matchRef);
    });

    removeCachedDocs({ matchIds: [matchId] });
    showToast("Match deleted and player stats reverted!", "success");
    return true;
  } catch (err) {
    console.error("Admin delete & revert failed:", err);
    showToast(err.message || "Failed to delete and revert match.", "error");
    return false;
  }
}

async function adminDeleteMatchAndRevert(matchId) {
  if (!isAdmin()) {
    showToast("Access denied: Admin privileges required.", "error");
    return false;
  }

  if (!confirm("Delete this match AND revert its stats?\n\nWinner loses -20 pts & -1 win; Loser regains +15 pts & -1 loss.")) {
    return false;
  }

  return executeDeleteAndRevert(matchId);
}

async function adminQuickDeleteFeedMatch(matchId) {
  if (!isAdmin()) {
    showToast("Access denied: Admin privileges required.", "error");
    return false;
  }

  const shouldRevert = confirm(
    "Remove this match from the Recent Matches Feed?\n\n• Click OK to Delete & Revert (+20 / -15 pts & win-loss stats)\n• Click Cancel for Delete Only (or Abort)"
  );

  if (shouldRevert) {
    return executeDeleteAndRevert(matchId);
  }

  if (!requireOnline("delete a match")) return false;

  if (confirm("Delete this feed entry ONLY without reverting player points or stats?")) {
    try {
      await deleteDoc(doc(db, "matches", matchId));
      removeCachedDocs({ matchIds: [matchId] });
      showToast("Match entry deleted (stats unchanged).", "info");
      return true;
    } catch (err) {
      console.error("Quick feed delete failed:", err);
      showToast("Failed to delete match.", "error");
      return false;
    }
  }

  return false;
}

async function adminAdjustPoints(uid, delta) {
  if (!requireOnline("adjust player points")) return false;
  if (!isAnyAdmin()) {
    showToast("Access denied: Admin privileges required.", "error");
    return false;
  }

  const player = getPlayerById(uid);
  if (!player) {
    showToast("Player not found.", "error");
    return false;
  }

  if (!canManagePointsFor(player)) {
    showToast("Protected account: You do not have permission to edit this user.", "error");
    return false;
  }

  const nextPoints = Math.max(0, (player.points || 1000) + delta);

  try {
    await updateDoc(doc(db, "users", uid), {
      points: nextPoints,
      updatedAt: serverTimestamp()
    });
    const sign = delta >= 0 ? `+${delta}` : `${delta}`;
    showToast(`Updated ${player.name}: ${sign} pts (Now ${nextPoints} pts).`, "success");
    return true;
  } catch (err) {
    console.error("Admin adjust points failed:", err);
    showToast("Failed to adjust player points.", "error");
    return false;
  }
}

async function adminSetCustomPoints(uid) {
  if (!requireOnline("set custom points")) return false;
  if (!isAnyAdmin()) {
    showToast("Access denied: Admin privileges required.", "error");
    return false;
  }

  const input = document.getElementById(`admin-custom-pts-${uid}`);
  if (!input) return false;

  const parsed = parseInt(input.value, 10);
  if (Number.isNaN(parsed) || parsed < 0) {
    showToast("Enter a valid non-negative integer for points.", "error");
    return false;
  }

  const player = getPlayerById(uid);
  if (!player) return false;

  if (!canManagePointsFor(player)) {
    showToast("Protected account: You do not have permission to edit this user.", "error");
    return false;
  }

  try {
    await updateDoc(doc(db, "users", uid), {
      points: parsed,
      updatedAt: serverTimestamp()
    });
    showToast(`Set ${player.name}'s rating to ${parsed} pts.`, "success");
    return true;
  } catch (err) {
    console.error("Admin custom points update failed:", err);
    showToast("Failed to set custom points.", "error");
    return false;
  }
}

async function adminToggleBanPlayer(uid) {
  if (!requireOnline("update player suspension")) return false;
  if (!isFullAdmin()) {
    showToast("Access denied: Full Admin privileges required.", "error");
    return false;
  }

  if (uid === AppState.currentUser?.uid) {
    showToast("You cannot suspend your own admin account.", "warning");
    return false;
  }

  const player = getPlayerById(uid);
  if (!player) return false;

  if (!canModerateAccount(player)) {
    showToast("Protected account: Super Admin cannot be suspended.", "error");
    return false;
  }

  const nextBanState = !Boolean(player.isBanned);

  try {
    await updateDoc(doc(db, "users", uid), {
      isBanned: nextBanState,
      updatedAt: serverTimestamp()
    });
    if (nextBanState) {
      showToast(`Suspended ${player.name}. Hidden from leaderboard (stats preserved).`, "warning");
    } else {
      showToast(`Unbanned ${player.name}! Restored to leaderboard with ${player.points} pts.`, "success");
    }
    return true;
  } catch (err) {
    console.error("Admin toggle ban failed:", err);
    showToast("Failed to update suspension status.", "error");
    return false;
  }
}

async function adminResetPlayerStats(uid) {
  if (!requireOnline("reset player stats")) return false;
  if (!isFullAdmin()) {
    showToast("Access denied: Full Admin privileges required.", "error");
    return false;
  }

  const player = getPlayerById(uid);
  if (!player) return false;

  if (!canModerateAccount(player)) {
    showToast("Protected account: Super Admin stats cannot be reset.", "error");
    return false;
  }

  if (!confirm(`Reset all stats for "${player.name}" (${player.studentId || "Player"})?\n\nThis will set their Points to 1000, Wins to 0, and Losses to 0.`)) {
    return false;
  }

  try {
    await updateDoc(doc(db, "users", uid), {
      points: 1000,
      wins: 0,
      losses: 0,
      matchesPlayed: 0,
      updatedAt: serverTimestamp()
    });
    const customInput = document.getElementById(`admin-custom-pts-${uid}`);
    if (customInput) customInput.value = "";
    showToast(`Reset ${player.name}'s stats to 1000 pts, 0W–0L.`, "info");
    return true;
  } catch (err) {
    console.error("Admin reset player stats failed:", err);
    showToast("Failed to reset player stats.", "error");
    return false;
  }
}

async function adminToggleStudentAdmin(uid) {
  if (!requireOnline("update admin roles")) return false;
  if (!isSuperAdmin()) {
    showToast("Access denied: Only Super Admin can manage Student Admin roles.", "error");
    return false;
  }

  const player = getPlayerById(uid);
  if (!player) return false;

  if (!isPlayerAccount(player) || (player.email || "").toLowerCase() === SUPER_ADMIN_EMAIL) {
    showToast("Only regular student accounts can be assigned Point Admin.", "warning");
    return false;
  }

  const nextVal = !Boolean(player.isStudentAdmin);
  const actionLabel = nextVal ? "promote" : "demote";

  if (!confirm(`${nextVal ? "Make" : "Remove"} "${player.name}" (${player.studentId}) ${nextVal ? "a Point Admin (Student Moderator)" : "from Point Admin"}?`)) {
    return false;
  }

  try {
    await updateDoc(doc(db, "users", uid), {
      isStudentAdmin: nextVal,
      updatedAt: serverTimestamp()
    });
    showToast(
      nextVal
        ? `${player.name} promoted to Student Point Admin!`
        : `Removed Point Admin access from ${player.name}.`,
      "success"
    );
    return true;
  } catch (err) {
    console.error(`Failed to ${actionLabel} student admin:`, err);
    showToast("Failed to update Student Admin role.", "error");
    return false;
  }
}

async function adminResetSeasonPoints() {
  if (!requireOnline("reset season points")) return false;
  if (!isFullAdmin()) {
    showToast("Access denied: Full Admin privileges required.", "error");
    return false;
  }

  if (!confirm("⚠️ RESET SEASON POINTS?\n\nThis will set ALL registered players back to 1000 points. Continue?")) {
    return false;
  }

  try {
    const usersSnap = await getDocs(collection(db, "users"));
    const playerDocs = usersSnap.docs.filter(d => {
      const data = d.data();
      const email = (data.email || "").toLowerCase();
      if (email === FACULTY_ADMIN_EMAIL || data.isPlayer === false || data.role === "faculty") return false;
      if (isFacultyAdmin() && email === SUPER_ADMIN_EMAIL) return false;
      return true;
    });

    // Firestore writeBatch supports up to 500 ops per batch
    for (let i = 0; i < playerDocs.length; i += 450) {
      const batch = writeBatch(db);
      const chunk = playerDocs.slice(i, i + 450);
      chunk.forEach(d => {
        batch.update(d.ref, { points: 1000, updatedAt: serverTimestamp() });
      });
      await batch.commit();
    }

    showToast(`Season reset complete! ${playerDocs.length} players set to 1000 pts.`, "success");
    return true;
  } catch (err) {
    console.error("Season reset failed:", err);
    showToast("Failed to reset season points.", "error");
    return false;
  }
}

const DEMO_RULES_SNIPPET = `match /users/{userId} {
  allow read: if true;
  allow write: if request.auth != null && (request.auth.uid == userId || request.auth.token.email in ['safonebepari@gmail.com', 'hasanuzzaman@cub.edu.bd']);
}`;

function buildDemoSeedDataset() {
  const nowMs = Date.now();
  const DAY_MS = 24 * 60 * 60 * 1000;

  const demoPlayers = [
    // CSE (5 accounts)
    { uid: "demo_cse_1", name: "Tanvir Ahmed", studentId: "263-040-11", department: "CSE", points: 1180, wins: 10, losses: 3 },
    { uid: "demo_cse_2", name: "Nusrat Jahan", studentId: "263-040-12", department: "CSE", points: 1120, wins: 7, losses: 3 },
    { uid: "demo_cse_3", name: "Mehedi Hasan", studentId: "263-040-15", department: "CSE", points: 1050, wins: 4, losses: 3 },
    { uid: "demo_cse_4", name: "Sajid Karim", studentId: "263-040-19", department: "CSE", points: 980, wins: 2, losses: 4 },
    { uid: "demo_cse_5", name: "Rafiqul Islam", studentId: "263-040-22", department: "CSE", points: 940, wins: 1, losses: 5 },

    // BBA (5 accounts)
    { uid: "demo_bba_1", name: "Farhan Sadik", studentId: "263-010-04", department: "BBA", points: 1160, wins: 9, losses: 3 },
    { uid: "demo_bba_2", name: "Tasnim Akter", studentId: "263-010-08", department: "BBA", points: 1090, wins: 6, losses: 3 },
    { uid: "demo_bba_3", name: "Arafat Hossain", studentId: "263-010-14", department: "BBA", points: 1020, wins: 3, losses: 3 },
    { uid: "demo_bba_4", name: "Maliha Chowdhury", studentId: "263-010-18", department: "BBA", points: 970, wins: 2, losses: 4 },
    { uid: "demo_bba_5", name: "Nayeem Rahman", studentId: "263-010-21", department: "BBA", points: 930, wins: 1, losses: 5 },

    // EEE (4 accounts)
    { uid: "demo_eee_1", name: "Zahidul Islam", studentId: "263-020-03", department: "EEE", points: 1140, wins: 8, losses: 3 },
    { uid: "demo_eee_2", name: "Sadia Afrin", studentId: "263-020-07", department: "EEE", points: 1060, wins: 5, losses: 4 },
    { uid: "demo_eee_3", name: "Rashedul Karim", studentId: "263-020-11", department: "EEE", points: 990, wins: 2, losses: 4 },
    { uid: "demo_eee_4", name: "Imran Mahmud", studentId: "263-020-16", department: "EEE", points: 950, wins: 1, losses: 4 },

    // ENG (4 accounts)
    { uid: "demo_eng_1", name: "Samira Kabir", studentId: "263-030-02", department: "ENG", points: 1110, wins: 7, losses: 2 },
    { uid: "demo_eng_2", name: "Tariqul Aziz", studentId: "263-030-06", department: "ENG", points: 1030, wins: 4, losses: 3 },
    { uid: "demo_eng_3", name: "Fariha Islam", studentId: "263-030-10", department: "ENG", points: 975, wins: 2, losses: 4 },
    { uid: "demo_eng_4", name: "Adnan Sami", studentId: "263-030-13", department: "ENG", points: 920, wins: 1, losses: 5 },

    // LLB (4 accounts)
    { uid: "demo_llb_1", name: "Mahmudul Hasan", studentId: "263-050-05", department: "LLB", points: 1130, wins: 8, losses: 3 },
    { uid: "demo_llb_2", name: "Jannatul Ferdous", studentId: "263-050-09", department: "LLB", points: 1040, wins: 4, losses: 3 },
    { uid: "demo_llb_3", name: "Shakil Ahmed", studentId: "263-050-12", department: "LLB", points: 985, wins: 2, losses: 4 },
    { uid: "demo_llb_4", name: "Rifat Jahan", studentId: "263-050-17", department: "LLB", points: 945, wins: 1, losses: 4 }
  ].map((p, idx) => {
    const initials = p.name.trim().split(/\s+/).map(n => n[0]).join("").substring(0, 2).toUpperCase() || "8B";
    return {
      ...p,
      email: `${p.uid}@demo.cub.edu.bd`,
      photoURL: `https://api.dicebear.com/7.x/avataaars/svg?seed=${encodeURIComponent(p.name)}`,
      role: "player",
      avatar: initials,
      profileLocked: true,
      isPlayer: true,
      isBanned: false,
      isStudentAdmin: false,
      isDemo: true,
      matchesPlayed: p.wins + p.losses,
      createdAt: Timestamp.fromMillis(nowMs - (15 * DAY_MS) + idx * 60000),
      updatedAt: Timestamp.fromMillis(nowMs)
    };
  });

  const byUid = Object.fromEntries(demoPlayers.map(p => [p.uid, p]));

  // 20 chronological verified matches spanning the past 14 days with lead changes & overtakes
  const matchPairs = [
    ["demo_bba_1", "demo_cse_4", "demo_bba_1"], // M1: BBA 20
    ["demo_eee_1", "demo_eng_3", "demo_eee_1"], // M2: EEE 20
    ["demo_bba_2", "demo_llb_4", "demo_bba_2"], // M3: BBA 40
    ["demo_cse_1", "demo_eee_3", "demo_cse_1"], // M4: CSE 20
    ["demo_llb_1", "demo_bba_5", "demo_llb_1"], // M5: LLB 20
    ["demo_eee_2", "demo_cse_5", "demo_eee_2"], // M6: EEE 40
    ["demo_cse_2", "demo_eng_4", "demo_cse_2"], // M7: CSE 40
    ["demo_eng_1", "demo_llb_3", "demo_eng_1"], // M8: ENG 20
    ["demo_llb_2", "demo_eee_4", "demo_llb_2"], // M9: LLB 40
    ["demo_bba_1", "demo_cse_3", "demo_bba_1"], // M10: BBA 60
    ["demo_cse_1", "demo_llb_2", "demo_cse_1"], // M11: CSE 60
    ["demo_llb_1", "demo_eng_2", "demo_llb_1"], // M12: LLB 60
    ["demo_bba_3", "demo_eee_2", "demo_bba_3"], // M13: BBA 80
    ["demo_eee_1", "demo_bba_4", "demo_eee_1"], // M14: EEE 60
    ["demo_cse_3", "demo_eng_3", "demo_cse_3"], // M15: CSE 80
    ["demo_eng_2", "demo_cse_4", "demo_eng_2"], // M16: ENG 40
    ["demo_cse_1", "demo_bba_2", "demo_cse_1"], // M17: CSE 100 (overtakes BBA)
    ["demo_bba_1", "demo_eee_1", "demo_bba_1"], // M18: BBA 100 (ties CSE)
    ["demo_llb_1", "demo_eee_3", "demo_llb_1"], // M19: LLB 80 (overtakes EEE)
    ["demo_cse_2", "demo_bba_1", "demo_cse_2"]  // M20: CSE 120 (takes #1)
  ];

  const adminUid = AppState.currentUser?.uid || "demo_admin";
  const demoMatches = matchPairs.map(([subId, oppId, winId], idx) => {
    const sub = byUid[subId];
    const opp = byUid[oppId];
    const win = byUid[winId];
    const lose = winId === subId ? opp : sub;
    const matchMs = nowMs - Math.round(((matchPairs.length - idx) / matchPairs.length) * 13.5 * DAY_MS);
    const ts = Timestamp.fromMillis(matchMs);
    const num = String(idx + 1).padStart(2, "0");

    return {
      id: `demo_match_${num}`,
      submittedBy: sub.uid,
      submitterName: sub.name,
      submitterStudentId: sub.studentId,
      opponentId: opp.uid,
      opponentName: opp.name,
      opponentStudentId: opp.studentId,
      winnerId: win.uid,
      winnerName: win.name,
      loserId: lose.uid,
      loserName: lose.name,
      status: "approved",
      winnerDelta: 20,
      loserDelta: -15,
      pointsDelta: 20,
      notes: "Demo ranked campus match",
      isDemo: true,
      createdAt: ts,
      approvedAt: Timestamp.fromMillis(matchMs + 120000),
      approvedBy: adminUid,
      updatedAt: Timestamp.fromMillis(nowMs)
    };
  });

  return { demoPlayers, demoMatches };
}

async function adminSeedDemoData() {
  if (!requireOnline("create demo accounts")) return false;
  if (!isFullAdmin()) {
    showToast("Access denied: Full Admin privileges required.", "error");
    return false;
  }

  const seedBtn = document.getElementById("btn-admin-seed-demo");
  const delBtn = document.getElementById("btn-admin-delete-demo");
  const prevText = seedBtn ? seedBtn.textContent : "";

  try {
    if (seedBtn) {
      seedBtn.disabled = true;
      seedBtn.textContent = "Seeding 22 players...";
    }
    if (delBtn) delBtn.disabled = true;

    const { demoPlayers, demoMatches } = buildDemoSeedDataset();
    const batch = writeBatch(db);

    demoPlayers.forEach(p => {
      batch.set(doc(db, "users", p.uid), p);
    });

    demoMatches.forEach(m => {
      const { id, ...matchDoc } = m;
      batch.set(doc(db, "matches", id), matchDoc);
    });

    await batch.commit();
    clearLocalSyncCache();
    await startFirestoreListeners(true);
    renderApp();
    showToast(`Seeded ${demoPlayers.length} demo players across 5 depts and ${demoMatches.length} verified matches!`, "success");
    return true;
  } catch (err) {
    console.error("Demo seed failed:", err);
    const errMsg = err?.message || String(err);
    showToast(`Failed to create demo accounts: ${errMsg}`, "error");
    alert(`Failed to create demo accounts:\n\n${errMsg}\n\nIf blocked by Firestore security rules, update your Firebase Console firestore.rules with:\n\n${DEMO_RULES_SNIPPET}`);
    return false;
  } finally {
    if (seedBtn) {
      seedBtn.disabled = false;
      seedBtn.textContent = prevText || "+ Create Demo Accounts";
    }
    if (delBtn) delBtn.disabled = false;
  }
}

async function adminDeleteDemoPlayer(uid) {
  if (!requireOnline("delete a demo account")) return false;
  if (!isFullAdmin()) {
    showToast("Access denied: Full Admin privileges required.", "error");
    return false;
  }

  const target = getPlayerById(uid);
  const isDemo = target?.isDemo === true || String(uid || "").startsWith("demo_");
  if (!isDemo) {
    showToast("Only demo accounts can be deleted individually here.", "error");
    return false;
  }

  if (!confirm(`Delete demo account "${target?.name || uid}"?`)) {
    return false;
  }

  try {
    await deleteDoc(doc(db, "users", uid));
    removeCachedDocs({ userIds: [uid] });
    showToast(`Deleted demo account ${target?.name || uid}.`, "success");
    return true;
  } catch (err) {
    console.error("Demo user delete failed:", err);
    const errMsg = err?.message || String(err);
    showToast(`Failed to delete demo account: ${errMsg}`, "error");
    alert(`Failed to delete demo account:\n\n${errMsg}\n\nFirestore rules snippet:\n\n${DEMO_RULES_SNIPPET}`);
    return false;
  }
}

async function adminDeleteDemoData() {
  if (!requireOnline("delete demo accounts")) return false;
  if (!isFullAdmin()) {
    showToast("Access denied: Full Admin privileges required.", "error");
    return false;
  }

  if (!confirm("Delete all demo players and demo matches?")) {
    return false;
  }

  const seedBtn = document.getElementById("btn-admin-seed-demo");
  const delBtn = document.getElementById("btn-admin-delete-demo");
  const prevText = delBtn ? delBtn.textContent : "";

  try {
    if (delBtn) {
      delBtn.disabled = true;
      delBtn.textContent = "Deleting Demo Data...";
    }
    if (seedBtn) seedBtn.disabled = true;

    const [usersSnap, matchesSnap] = await Promise.all([
      getDocs(collection(db, "users")),
      getDocs(collection(db, "matches"))
    ]);

    const demoRefs = [];
    usersSnap.docs.forEach(d => {
      const data = d.data();
      if (data.isDemo === true || d.id.startsWith("demo_")) {
        demoRefs.push(d.ref);
      }
    });
    matchesSnap.docs.forEach(d => {
      const data = d.data();
      if (data.isDemo === true || d.id.startsWith("demo_")) {
        demoRefs.push(d.ref);
      }
    });

    if (demoRefs.length === 0) {
      showToast("No demo players or matches found to delete.", "info");
      return true;
    }

    for (let i = 0; i < demoRefs.length; i += 450) {
      const batch = writeBatch(db);
      demoRefs.slice(i, i + 450).forEach(ref => batch.delete(ref));
      await batch.commit();
    }

    clearLocalSyncCache();
    await startFirestoreListeners(true);
    renderApp();
    showToast(`Deleted ${demoRefs.length} demo records cleanly. Real accounts & matches untouched.`, "success");
    return true;
  } catch (err) {
    console.error("Demo delete failed:", err);
    const errMsg = err?.message || String(err);
    showToast(`Failed to delete demo accounts: ${errMsg}`, "error");
    alert(`Failed to delete demo accounts:\n\n${errMsg}\n\nIf blocked by Firestore security rules, update your Firebase Console firestore.rules with:\n\n${DEMO_RULES_SNIPPET}`);
    return false;
  } finally {
    if (delBtn) {
      delBtn.disabled = false;
      delBtn.textContent = prevText || "Delete All Demo Accounts";
    }
    if (seedBtn) seedBtn.disabled = false;
  }
}

/* ===================================================================
   UI Rendering Functions
   =================================================================== */

function renderApp() {
  renderHeaderAuth();
  renderAdminVisibility();
  renderSuspensionBanner();
  renderLeaderboard();
  renderStats();
  renderRecentMatches();
  renderSubmitMatchView();
  renderApprovals();
  renderProfile();
  if (isAnyAdmin()) {
    renderAdminPanel();
  }
  updateBadgeCounters();
}

function renderSuspensionBanner() {
  const appContainer = document.getElementById("app-container");
  const mainBody = document.getElementById("main-content");
  if (!appContainer || !mainBody) return;

  let banner = document.getElementById("suspension-banner");
  if (!banner) {
    banner = document.createElement("div");
    banner.id = "suspension-banner";
    banner.className = "suspension-banner hidden";
    banner.setAttribute("role", "alert");
    banner.innerHTML = `
      <div class="suspension-banner-inner">
        <span class="suspension-icon" aria-hidden="true">🚫</span>
        <div class="suspension-text">
          <strong>Account Suspended by Admin.</strong> Contact the CUB 8-Ball Admin to appeal.
        </div>
      </div>
    `;
    appContainer.insertBefore(banner, mainBody);
  }

  banner.classList.toggle("hidden", !isCurrentUserBanned());
}

function renderAdminVisibility() {
  const adminAllowed = isAnyAdmin();
  const facultyMode = isFacultyAdmin();

  const pcTab = document.getElementById("pc-tab-admin");
  const profileAdminCard = document.getElementById("profile-admin-card");
  const pcSubmit = document.getElementById("pc-tab-submit");
  const pcApprovals = document.getElementById("pc-tab-approvals");

  if (pcTab) pcTab.classList.toggle("hidden", !adminAllowed);
  if (profileAdminCard) profileAdminCard.classList.toggle("hidden", !adminAllowed);

  // Keep desktop Faculty Proctor nav focused while preserving symmetrical 5-tab mobile bottom bar
  if (pcSubmit) pcSubmit.classList.toggle("hidden", facultyMode);
  if (pcApprovals) pcApprovals.classList.toggle("hidden", facultyMode);

  if (!adminAllowed && AppState.activeTab === "admin") {
    switchTab("leaderboard");
  }
}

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
      if (ptsEl) {
        if (isFacultyAdmin() || !isPlayerAccount(AppState.currentUser)) {
          ptsEl.textContent = "Faculty • Proctor";
          ptsEl.classList.add("header-faculty-badge");
        } else {
          ptsEl.textContent = `${AppState.currentUser.points} pts`;
          ptsEl.classList.remove("header-faculty-badge");
        }
      }
    }
  } else {
    if (btnLogin) btnLogin.classList.remove("hidden");
    if (userPill) userPill.classList.add("hidden");
  }
}

function matchesDepartment(player, deptFilter) {
  if (!deptFilter || deptFilter === "ALL") return true;
  const dept = (player.department || "").toUpperCase();
  if (deptFilter === "ENG") {
    return /\bENG\b|\bENGLISH\b/.test(dept);
  }
  return dept.includes(deptFilter);
}

const DEPT_COLORS = {
  CSE: "#0284C7",
  BBA: "#9E1B34",
  EEE: "#D97706",
  ENG: "#059669",
  LLB: "#7C3AED"
};

function getDepartmentColor(deptCode) {
  return DEPT_COLORS[deptCode] || "#EA580C";
}

function normalizeDepartmentCode(rawDept) {
  const cleaned = String(rawDept || "").trim().toUpperCase();
  if (!cleaned) return "OTHER";
  if (/\bENG\b|\bENGLISH\b/.test(cleaned)) return "ENG";
  if (/\bCSE\b/.test(cleaned)) return "CSE";
  if (/\bBBA\b/.test(cleaned)) return "BBA";
  if (/\bEEE\b/.test(cleaned)) return "EEE";
  if (/\bLLB\b/.test(cleaned)) return "LLB";
  return cleaned;
}

function buildMonotoneSplinePath(points) {
  if (!points || points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  if (points.length === 2) {
    const p0 = points[0];
    const p1 = points[1];
    const dx = p1.x - p0.x;
    const cp1x = p0.x + dx / 3;
    const cp2x = p1.x - dx / 3;
    return `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} C ${cp1x.toFixed(1)} ${p0.y.toFixed(1)}, ${cp2x.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }

  const n = points.length;
  const dx = new Array(n - 1);
  const dy = new Array(n - 1);
  const slopes = new Array(n - 1);

  for (let i = 0; i < n - 1; i++) {
    dx[i] = points[i + 1].x - points[i].x;
    dy[i] = points[i + 1].y - points[i].y;
    slopes[i] = dx[i] !== 0 ? dy[i] / dx[i] : 0;
  }

  // Fritsch-Carlson monotone cubic Hermite tangents (monotoneX)
  const m = new Array(n);
  m[0] = slopes[0];
  m[n - 1] = slopes[n - 2];

  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      m[i] = 0;
    } else {
      const w1 = dx[i - 1] + 2 * dx[i];
      const w2 = 2 * dx[i - 1] + dx[i];
      m[i] = (w1 + w2) / (w1 / slopes[i - 1] + w2 / slopes[i]);
    }
  }

  // Enforce strict monotonicity (no overshoot, no backward loops)
  for (let i = 0; i < n - 1; i++) {
    if (slopes[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const alpha = m[i] / slopes[i];
      const beta = m[i + 1] / slopes[i];
      const magSq = alpha * alpha + beta * beta;
      if (magSq > 9) {
        const tau = 3 / Math.sqrt(magSq);
        m[i] = tau * alpha * slopes[i];
        m[i + 1] = tau * beta * slopes[i];
      }
    }
  }

  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const h = dx[i];
    const cp1x = p0.x + h / 3;
    const cp1y = p0.y + (m[i] * h) / 3;
    const cp2x = p1.x - h / 3;
    const cp2y = p1.y - (m[i + 1] * h) / 3;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

function buildSmoothSvgPath(points) {
  return buildMonotoneSplinePath(points);
}

function computeDepartmentProgression() {
  const activePlayers = AppState.players.filter(p => p.isBanned !== true && isPlayerAccount(p));
  const playerDeptByUid = new Map();
  const deptMap = new Map();

  activePlayers.forEach(p => {
    const dept = normalizeDepartmentCode(p.department);
    playerDeptByUid.set(p.uid, dept);
    if (!deptMap.has(dept)) {
      deptMap.set(dept, {
        dept,
        color: getDepartmentColor(dept),
        players: [],
        playerCount: 0,
        totalPoints: 0,
        totalWins: 0,
        totalGames: 0,
        winRate: 0,
        mvp: null,
        matchWinsInLog: 0,
        series: []
      });
    }
    const entry = deptMap.get(dept);
    entry.players.push(p);
    entry.playerCount += 1;
    entry.totalPoints += Number(p.points) || 0;
    entry.totalWins += Number(p.wins) || 0;
    entry.totalGames += getMatchesPlayed(p);
  });

  const approvedMatches = AppState.matches
    .filter(m => isApprovedMatchStatus(m.status))
    .sort((a, b) => toMillis(a.approvedAt || a.createdAt) - toMillis(b.approvedAt || b.createdAt));

  approvedMatches.forEach(m => {
    const winnerId = getWinnerId(m);
    const winnerDept = playerDeptByUid.get(winnerId);
    if (winnerDept && deptMap.has(winnerDept)) {
      deptMap.get(winnerDept).matchWinsInLog += 1;
    }
  });

  const departments = Array.from(deptMap.values()).map(entry => {
    entry.winRate = entry.totalGames > 0 ? Math.round((entry.totalWins / entry.totalGames) * 100) : 0;
    const sortedMembers = [...entry.players].sort((a, b) => {
      if ((b.points || 0) !== (a.points || 0)) return (b.points || 0) - (a.points || 0);
      const aPlayed = getMatchesPlayed(a);
      const bPlayed = getMatchesPlayed(b);
      const aRate = aPlayed > 0 ? (a.wins || 0) / aPlayed : 0;
      const bRate = bPlayed > 0 ? (b.wins || 0) / bPlayed : 0;
      return bRate - aRate;
    });
    entry.mvp = sortedMembers[0] || null;
    return entry;
  });

  departments.sort((a, b) => {
    if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
    if (b.winRate !== a.winRate) return b.winRate - a.winRate;
    return b.playerCount - a.playerCount;
  });

  // Build chronological cumulative battle points earned from 0 per department
  const runningPts = new Map();
  departments.forEach(d => {
    runningPts.set(d.dept, 0);
    d.series = [{ matchIndex: 0, label: "Start", points: 0 }];
  });

  approvedMatches.forEach((m, idx) => {
    const winnerId = getWinnerId(m);
    const winnerDept = playerDeptByUid.get(winnerId);
    const winDelta = typeof m.winnerDelta === "number" && m.winnerDelta > 0
      ? m.winnerDelta
      : (typeof m.pointsDelta === "number" && m.pointsDelta > 0 ? m.pointsDelta : 20);

    if (winnerDept && runningPts.has(winnerDept)) {
      runningPts.set(winnerDept, runningPts.get(winnerDept) + winDelta);
    }

    const matchNum = idx + 1;
    departments.forEach(d => {
      d.series.push({
        matchIndex: matchNum,
        label: `Match #${matchNum}`,
        points: runningPts.get(d.dept)
      });
    });
  });

  departments.forEach(d => {
    d.battlePoints = runningPts.get(d.dept) || 0;
  });

  // If no approved matches exist yet, add a second point at 0 so lines render cleanly
  if (approvedMatches.length === 0) {
    departments.forEach(d => {
      d.series.push({
        matchIndex: 1,
        label: "Now",
        points: 0
      });
    });
  }

  return { departments, totalRankedMatches: approvedMatches.length };
}

let lastDeptChartMeta = null;

function hideDeptChartTooltip() {
  const tooltip = document.getElementById("dept-chart-tooltip");
  const crosshair = document.getElementById("dept-crosshair-line");
  const dotsGroup = document.getElementById("dept-crosshair-dots");
  if (tooltip) tooltip.classList.add("hidden");
  if (crosshair) crosshair.style.display = "none";
  if (dotsGroup) {
    dotsGroup.style.display = "none";
    dotsGroup.innerHTML = "";
  }
}

function handleDeptChartScrub(clientX) {
  if (!lastDeptChartMeta) return;
  const stage = document.getElementById("dept-chart-stage");
  const svg = stage?.querySelector(".dept-progression-svg");
  const tooltip = document.getElementById("dept-chart-tooltip");
  const crosshair = document.getElementById("dept-crosshair-line");
  const dotsGroup = document.getElementById("dept-crosshair-dots");
  if (!stage || !svg || !tooltip || !crosshair || !dotsGroup) return;

  const { W, padL, plotW, padT, plotH, minVal, maxVal, maxXIdx, visibleDepts } = lastDeptChartMeta;
  const svgRect = svg.getBoundingClientRect();
  if (!svgRect.width) return;

  const svgX = ((clientX - svgRect.left) / svgRect.width) * W;
  const clampedSvgX = Math.max(padL, Math.min(padL + plotW, svgX));
  const ratioX = (clampedSvgX - padL) / plotW;
  const idx = Math.round(ratioX * maxXIdx);
  const snapX = padL + (idx / maxXIdx) * plotW;

  crosshair.setAttribute("x1", snapX.toFixed(1));
  crosshair.setAttribute("x2", snapX.toFixed(1));
  crosshair.style.display = "block";

  const rows = visibleDepts
    .map(d => {
      const pt = d.series[idx] || d.series[d.series.length - 1];
      const y = padT + plotH - ((pt.points - minVal) / (maxVal - minVal)) * plotH;
      return { dept: d.dept, color: d.color, points: pt.points, label: pt.label, y };
    })
    .sort((a, b) => b.points - a.points);

  dotsGroup.innerHTML = rows.map(r => `
    <circle cx="${snapX.toFixed(1)}" cy="${r.y.toFixed(1)}" r="4.8" fill="${r.color}" stroke="#FFFFFF" stroke-width="2" />
  `).join("");
  dotsGroup.style.display = "block";

  const matchLabel = rows[0]?.label || `Match #${idx}`;
  tooltip.innerHTML = `
    <div class="dept-tooltip-meta" style="margin-bottom:0.2rem;">${escapeHtml(matchLabel)}</div>
    ${rows.map(r => `
      <div class="dept-tooltip-row">
        <span class="dept-tooltip-row-left">
          <span class="dept-legend-dot" style="--dept-color: ${r.color}"></span>
          <span>${escapeHtml(r.dept)}</span>
        </span>
        <span class="dept-tooltip-row-val">${r.points > 0 ? `+${r.points}` : r.points} pts</span>
      </div>
    `).join("")}
  `;

  const stageRect = stage.getBoundingClientRect();
  const pxX = (snapX / W) * svgRect.width + (svgRect.left - stageRect.left);
  const topY = Math.min(...rows.map(r => r.y));
  const pxY = (topY / lastDeptChartMeta.H) * svgRect.height + (svgRect.top - stageRect.top);

  const clampedPxX = Math.max(78, Math.min(stageRect.width - 78, pxX));
  const clampedPxY = Math.max(66, pxY - 6);

  tooltip.style.left = `${clampedPxX}px`;
  tooltip.style.top = `${clampedPxY}px`;
  tooltip.classList.remove("hidden");
}

function renderStats() {
  const leadingDeptEl = document.getElementById("stats-leading-dept");
  const verifiedMatchesEl = document.getElementById("stats-verified-matches");
  const activeDeptsEl = document.getElementById("stats-active-depts");
  const legendEl = document.getElementById("dept-legend-pills");
  const focusBadgeEl = document.getElementById("dept-prog-focus-badge");
  const svgWrapEl = document.getElementById("dept-progression-svg-wrap");
  const cardsContainer = document.getElementById("dept-battle-cards");
  const breakdownCountEl = document.getElementById("dept-breakdown-count");

  const { departments, totalRankedMatches } = computeDepartmentProgression();

  if (AppState.highlightedStatsDept && !departments.some(d => d.dept === AppState.highlightedStatsDept)) {
    AppState.highlightedStatsDept = null;
  }

  const focusedDept = AppState.highlightedStatsDept;
  const isSingleFocus = Boolean(focusedDept);

  if (leadingDeptEl) leadingDeptEl.textContent = departments.length > 0 ? departments[0].dept : "—";
  if (verifiedMatchesEl) verifiedMatchesEl.textContent = totalRankedMatches;
  if (activeDeptsEl) activeDeptsEl.textContent = departments.length;
  if (breakdownCountEl) {
    breakdownCountEl.textContent = `${departments.length} department${departments.length === 1 ? "" : "s"}`;
  }

  if (focusBadgeEl) {
    if (isSingleFocus) {
      focusBadgeEl.textContent = `Showing ${focusedDept} Only • Tap All to reset`;
      focusBadgeEl.classList.remove("hidden");
    } else {
      focusBadgeEl.classList.add("hidden");
    }
  }

  if (legendEl) {
    const allPillHTML = `
      <button type="button"
              class="dept-legend-pill ${!isSingleFocus ? "is-active" : ""}"
              data-legend-dept="ALL"
              style="--dept-color: #9E1B34">
        <span>All</span>
      </button>
    `;
    const deptPillsHTML = departments.map(d => {
      const isHighlighted = focusedDept === d.dept;
      const isDimmed = isSingleFocus && !isHighlighted;
      return `
        <button type="button"
                class="dept-legend-pill ${isHighlighted ? "is-active" : ""} ${isDimmed ? "is-dimmed" : ""}"
                data-legend-dept="${escapeHtml(d.dept)}"
                style="--dept-color: ${d.color}">
          <span class="dept-legend-dot"></span>
          <span>${escapeHtml(d.dept)}</span>
        </button>
      `;
    }).join("");
    legendEl.innerHTML = allPillHTML + deptPillsHTML;
  }

  hideDeptChartTooltip();
  lastDeptChartMeta = null;

  if (svgWrapEl) {
    if (departments.length === 0) {
      svgWrapEl.innerHTML = `
        <div class="dept-chart-empty">
          No verified student players yet. Department progression curves will appear automatically once players register.
        </div>
      `;
    } else {
      const visibleDepts = isSingleFocus
        ? departments.filter(d => d.dept === focusedDept)
        : departments;

      const W = 640;
      const H = 265;
      const padL = 48;
      const padR = 18;
      const padT = 18;
      const padB = 32;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;

      const visiblePts = visibleDepts.flatMap(d => d.series.map(pt => pt.points));
      const minVal = 0;
      const rawMax = Math.max(0, ...visiblePts);
      const roundStep = rawMax <= 160 ? 25 : 50;
      const maxVal = rawMax > 0
        ? Math.max(roundStep * 2, Math.ceil((rawMax / 0.8) / roundStep) * roundStep)
        : 100;

      const stepCount = visibleDepts[0].series.length;
      const maxXIdx = Math.max(1, stepCount - 1);

      lastDeptChartMeta = {
        W, H, padL, padR, padT, padB, plotW, plotH,
        minVal, maxVal, maxXIdx, visibleDepts, totalRankedMatches
      };

      // Subtle dotted horizontal grid lines & left Y-axis ticks (5 ticks)
      const yGridSvg = [];
      for (let i = 0; i <= 4; i++) {
        const ratio = i / 4;
        const y = padT + plotH - ratio * plotH;
        const val = Math.round(minVal + ratio * (maxVal - minVal));
        yGridSvg.push(`
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="rgba(158, 27, 52, 0.12)" stroke-dasharray="2 4"/>
          <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#475569" font-size="11" font-weight="600">${val}</text>
        `);
      }

      // Subtle dotted vertical grid lines & bottom X-axis labels
      const xTickIndices = stepCount <= 6
        ? Array.from({ length: stepCount }, (_, i) => i)
        : Array.from(new Set([0, Math.round(maxXIdx * 0.25), Math.round(maxXIdx * 0.5), Math.round(maxXIdx * 0.75), maxXIdx]));

      const xGridSvg = xTickIndices.map(idx => {
        const x = padL + (idx / maxXIdx) * plotW;
        const label = totalRankedMatches === 0
          ? (idx === 0 ? "Start" : "Now")
          : (idx === 0 ? "Start" : `M${idx}`);
        return `
          <line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + plotH}" stroke="rgba(158, 27, 52, 0.12)" stroke-dasharray="2 4" />
          <text x="${x.toFixed(1)}" y="${H - 9}" text-anchor="middle" fill="#475569" font-size="11" font-weight="600">${label}</text>
        `;
      });

      const baseLineY = (padT + plotH).toFixed(1);
      const topOpacity = isSingleFocus ? "0.35" : "0.14";
      const bottomOpacity = isSingleFocus ? "0.02" : "0.0";

      const defsSvg = visibleDepts.map((d, idx) => `
        <linearGradient id="deptAreaGrad_${idx}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${d.color}" stop-opacity="${topOpacity}"/>
          <stop offset="100%" stop-color="${d.color}" stop-opacity="${bottomOpacity}"/>
        </linearGradient>
      `).join("");

      const curvesSvg = visibleDepts.map((d, idx) => {
        // Use distinct inflection points (Start + each point gain + final point) with Monotone Cubic Hermite Spline (monotoneX)
        const keyPoints = [];
        for (let i = 0; i < d.series.length; i++) {
          const isFirst = i === 0;
          const isLast = i === d.series.length - 1;
          const changed = i > 0 && d.series[i].points !== d.series[i - 1].points;
          if (isFirst || isLast || changed) {
            const x = padL + (i / maxXIdx) * plotW;
            const y = padT + plotH - ((d.series[i].points - minVal) / (maxVal - minVal)) * plotH;
            keyPoints.push({ x, y });
          }
        }

        const lineD = buildMonotoneSplinePath(keyPoints);
        const lastPt = keyPoints[keyPoints.length - 1];
        const firstPt = keyPoints[0];
        const areaD = `${lineD} L ${lastPt.x.toFixed(1)} ${baseLineY} L ${firstPt.x.toFixed(1)} ${baseLineY} Z`;

        return `
          <g class="dept-line-group">
            <path d="${areaD}" fill="url(#deptAreaGrad_${idx})" />
            <path class="dept-line-path" d="${lineD}" stroke="${d.color}" />
          </g>
        `;
      }).join("");

      svgWrapEl.innerHTML = `
        <svg class="dept-progression-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Department Battle smooth area-gradient points progression chart">
          <defs>${defsSvg}</defs>
          ${yGridSvg.join("")}
          ${xGridSvg.join("")}
          ${curvesSvg}
          <line id="dept-crosshair-line" class="dept-crosshair-line" x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" style="display:none;" />
          <g id="dept-crosshair-dots" style="display:none;"></g>
          <rect class="dept-scrub-overlay" x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="transparent" />
        </svg>
      `;
    }
  }

  if (cardsContainer) {
    if (departments.length === 0) {
      cardsContainer.innerHTML = "";
    } else {
      cardsContainer.innerHTML = departments.map((d, idx) => {
        const isLeader = idx === 0;
        const isFocused = focusedDept === d.dept;
        const mvpName = d.mvp ? escapeHtml(d.mvp.name) : "—";
        const mvpPts = d.mvp ? `${d.mvp.points} pts` : "—";
        return `
          <div class="dept-mini-card ${isLeader ? "is-leader" : ""} ${isFocused ? "is-focused" : ""}" data-card-dept="${escapeHtml(d.dept)}" style="--dept-color: ${d.color};">
            <div class="dept-mini-top">
              <div class="dept-mini-badge-wrap">
                <span class="dept-color-dot" style="background-color: ${d.color};"></span>
                <span class="dept-rank-pill">#${idx + 1}</span>
                <span class="dept-mini-code">${escapeHtml(d.dept)}</span>
                ${isLeader ? `<span class="dept-mini-leader-tag">👑 Leader</span>` : ""}
              </div>
              <span class="dept-mini-pts">${d.totalPoints} pts</span>
            </div>

            <div class="dept-mini-stats">
              <div>
                <span class="dept-mini-stat-val">${d.playerCount}</span>
                <span class="dept-mini-stat-lbl">Players</span>
              </div>
              <div>
                <span class="dept-mini-stat-val">${d.winRate}%</span>
                <span class="dept-mini-stat-lbl">Win Rate</span>
              </div>
              <div>
                <span class="dept-mini-stat-val">${d.totalWins}</span>
                <span class="dept-mini-stat-lbl">Wins</span>
              </div>
            </div>

            <div class="dept-mini-mvp">
              <span class="dept-mini-mvp-label">Dept MVP</span>
              <span class="dept-mini-mvp-player" ${d.mvp ? `data-uid="${d.mvp.uid}" onclick="event.stopPropagation(); openPublicPlayerProfile('${d.mvp.uid}')"` : ""}>
                <span class="dept-mini-mvp-name" title="${mvpName}">${mvpName}</span>
                <span class="dept-mini-mvp-pts">${mvpPts}</span>
              </span>
            </div>
          </div>
        `;
      }).join("");
    }
  }
}

function renderLeaderboard() {
  const container = document.getElementById("leaderboard-container");
  const podiumContainer = document.getElementById("podium-section");
  const searchInput = document.getElementById("leaderboard-search");
  const playersCountLabel = document.getElementById("players-count-label");

  const totalPlayersEl = document.getElementById("stat-total-players");
  const totalMatchesEl = document.getElementById("stat-total-matches");
  const topScoreEl = document.getElementById("stat-top-score");

  const queryText = (searchInput?.value || "").trim().toLowerCase();
  const activeDept = AppState.activeDept || "ALL";
  const isFiltered = Boolean(queryText) || activeDept !== "ALL";

  // Soft-ban & faculty isolation filter: exclude suspended and non-player (Faculty) accounts from public rankings
  const activePlayers = AppState.players.filter(p => p.isBanned !== true && isPlayerAccount(p));

  const sortedPlayers = [...activePlayers].sort((a, b) => {
    if ((b.points || 0) !== (a.points || 0)) return (b.points || 0) - (a.points || 0);
    const aPlayed = getMatchesPlayed(a);
    const bPlayed = getMatchesPlayed(b);
    const aRate = aPlayed > 0 ? (a.wins || 0) / aPlayed : 0;
    const bRate = bPlayed > 0 ? (b.wins || 0) / bPlayed : 0;
    return bRate - aRate;
  });

  if (totalPlayersEl) totalPlayersEl.textContent = activePlayers.length;
  const approvedMatchesCount = AppState.matches.filter(m => isApprovedMatchStatus(m.status)).length;
  if (totalMatchesEl) totalMatchesEl.textContent = approvedMatchesCount;
  if (topScoreEl) topScoreEl.textContent = sortedPlayers.length > 0 ? sortedPlayers[0].points : 1000;

  if (podiumContainer) {
    if (sortedPlayers.length >= 2 && !isFiltered) {
      podiumContainer.style.display = "grid";
      const p1 = sortedPlayers[0];
      const p2 = sortedPlayers[1];
      const p3 = sortedPlayers[2] || null;

      podiumContainer.innerHTML = `
        <div class="podium-card rank-2 clickable-player" data-uid="${p2.uid}" onclick="openPublicPlayerProfile('${p2.uid}')">
          <div class="podium-avatar-wrap">
            <div class="podium-avatar">${renderAvatarHTML(p2)}</div>
            <span class="podium-badge">#2</span>
          </div>
          <div class="podium-name" title="${escapeHtml(p2.name)}">${escapeHtml(p2.name)}</div>
          <div class="podium-id">${escapeHtml(p2.studentId)}</div>
          <div class="podium-points">${p2.points} pts</div>
        </div>

        <div class="podium-card rank-1 clickable-player" data-uid="${p1.uid}" onclick="openPublicPlayerProfile('${p1.uid}')">
          <span class="podium-crown">👑</span>
          <div class="podium-avatar-wrap">
            <div class="podium-avatar">${renderAvatarHTML(p1)}</div>
            <span class="podium-badge">#1</span>
          </div>
          <div class="podium-name" title="${escapeHtml(p1.name)}">${escapeHtml(p1.name)}</div>
          <div class="podium-id">${escapeHtml(p1.studentId)}</div>
          <div class="podium-points">${p1.points} pts</div>
        </div>

        ${p3 ? `
          <div class="podium-card rank-3 clickable-player" data-uid="${p3.uid}" onclick="openPublicPlayerProfile('${p3.uid}')">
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

  const baseList = (!isFiltered && sortedPlayers.length >= 2)
    ? sortedPlayers.slice(3)
    : sortedPlayers;

  const filteredPlayers = baseList.filter(p => {
    if (!matchesDepartment(p, activeDept)) return false;
    if (!queryText) return true;
    return (p.name || "").toLowerCase().includes(queryText) || (p.studentId || "").toLowerCase().includes(queryText);
  });

  if (playersCountLabel) {
    if (!AppState.usersLoaded) {
      playersCountLabel.textContent = "Loading ladder...";
    } else if (sortedPlayers.length === 0) {
      playersCountLabel.textContent = "No registered players yet";
    } else if (isFiltered) {
      const deptSuffix = activeDept !== "ALL" ? ` in ${activeDept}` : "";
      playersCountLabel.textContent = `Found ${filteredPlayers.length} matching player${filteredPlayers.length === 1 ? "" : "s"}${deptSuffix}`;
    } else if (sortedPlayers.length > 3) {
      playersCountLabel.textContent = `Ranks #4–#${sortedPlayers.length} (Top 3 on podium)`;
    } else {
      playersCountLabel.textContent = `Top ${sortedPlayers.length} ranked on podium`;
    }
  }

  if (!container) return;

  if (!AppState.usersLoaded) {
    container.innerHTML = `
      <div class="empty-state-card">
        <div class="empty-icon">🎱</div>
        <h4>Syncing Leaderboard...</h4>
        <p>Connecting to live CUB rankings.</p>
      </div>
    `;
    return;
  }

  if (filteredPlayers.length === 0) {
    if (!isFiltered && sortedPlayers.length >= 2) {
      container.innerHTML = "";
      return;
    }

    let emptyTitle = "No Players Found";
    let emptyDetail = "";
    if (!isFiltered && sortedPlayers.length === 0) {
      emptyTitle = "Be the First on the Ladder!";
      emptyDetail = "Sign in with Google to claim your spot on the CUB 8-Ball leaderboard.";
    } else if (activeDept !== "ALL" && !queryText) {
      emptyDetail = `No players found in <strong>${escapeHtml(activeDept)}</strong>.`;
    } else {
      emptyDetail = `No student matching "<strong>${escapeHtml(queryText)}</strong>"${activeDept !== "ALL" ? ` in <strong>${escapeHtml(activeDept)}</strong>` : ""} was found.`;
    }

    container.innerHTML = `
      <div class="empty-state-card">
        <div class="empty-icon">${!isFiltered && sortedPlayers.length === 0 ? "🏆" : "🔍"}</div>
        <h4>${emptyTitle}</h4>
        <p>${emptyDetail}</p>
      </div>
    `;
    return;
  }

  container.innerHTML = filteredPlayers.map((player) => {
    const globalRank = sortedPlayers.findIndex(p => p.uid === player.uid) + 1;
    const isMe = AppState.currentUser && AppState.currentUser.uid === player.uid;

    let rankClass = "lb-rank-num";
    let rankBadgeText = `#${globalRank}`;
    if (globalRank === 1) { rankClass += " top-1"; rankBadgeText = "🥇"; }
    else if (globalRank === 2) { rankClass += " top-2"; rankBadgeText = "🥈"; }
    else if (globalRank === 3) { rankClass += " top-3"; rankBadgeText = "🥉"; }

    const played = getMatchesPlayed(player);
    const wins = player.wins || 0;
    const losses = player.losses || 0;
    const winRate = played > 0 ? Math.round((wins / played) * 100) : 0;

    return `
      <div class="lb-player-row clickable-player ${isMe ? "is-current-user" : ""}" data-uid="${player.uid}" onclick="openPublicPlayerProfile('${player.uid}')">
        <div class="lb-left-cluster">
          <div class="${rankClass}">${rankBadgeText}</div>
          <div class="lb-avatar">${renderAvatarHTML(player)}</div>
          <div class="lb-info">
            <span class="lb-name">${escapeHtml(player.name)}</span>
            <span class="lb-sub">
              <span>${escapeHtml(player.studentId)}</span> • <span>${escapeHtml(player.department || "CUB")}</span>
            </span>
          </div>
        </div>

        <div class="lb-right-cluster">
          <span class="lb-pts">${player.points} <small style="font-size:0.7em">PTS</small></span>
          <span class="lb-record">
            <span class="w">${wins}W</span> - <span class="l">${losses}L</span> 
            (${winRate}%)
          </span>
        </div>
      </div>
    `;
  }).join("");
}

function renderRecentMatches() {
  const container = document.getElementById("recent-matches-container");
  if (!container) return;

  const approvedMatches = AppState.matches
    .filter(m => isApprovedMatchStatus(m.status))
    .sort((a, b) => toMillis(b.approvedAt || b.createdAt) - toMillis(a.approvedAt || a.createdAt))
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
    const winnerId = getWinnerId(match);
    const loserId = getLoserId(match);
    const winnerPlayer = getPlayerById(winnerId);
    const loserPlayer = getPlayerById(loserId);

    const winnerName = winnerPlayer?.name || match.winnerName || (winnerId === getSubmitterId(match) ? match.submitterName : match.opponentName) || "Player";
    const loserName = loserPlayer?.name || match.loserName || (loserId === getSubmitterId(match) ? match.submitterName : match.opponentName) || "Opponent";
    const avatarTarget = winnerPlayer || { name: winnerName };

    const timeAgo = formatTimeAgo(toDateObj(match.approvedAt || match.createdAt));
    const adminTrashBtn = isAdmin()
      ? `<button type="button" class="btn-feed-delete" title="Admin: Delete Match" aria-label="Delete Match" onclick="event.stopPropagation(); adminQuickDeleteFeedMatch('${match.id}')">🗑️</button>`
      : "";

    return `
      <div class="match-feed-card">
        <div class="feed-vs-block">
          <div class="feed-winner-avatar clickable-player" onclick="openPublicPlayerProfile('${winnerId}')">${renderAvatarHTML(avatarTarget)}</div>
          <div class="feed-text">
            <div class="feed-headline">
              <strong class="feed-player-link" onclick="openPublicPlayerProfile('${winnerId}')">${escapeHtml(winnerName)}</strong> defeated <span class="feed-player-link" onclick="openPublicPlayerProfile('${loserId}')">${escapeHtml(loserName)}</span>
            </div>
            <div class="feed-meta">
              ${escapeHtml(match.notes || "Verified match")} • ${timeAgo}
            </div>
          </div>
        </div>
        ${isAdmin() ? `
          <div class="feed-right-cluster">
            <div class="feed-pts-badge">+20 / -15</div>
            ${adminTrashBtn}
          </div>
        ` : `<div class="feed-pts-badge">+20 / -15</div>`}
      </div>
    `;
  }).join("");
}

function renderSubmitMatchView() {
  const loginPrompt = document.getElementById("submit-login-prompt");
  const matchForm = document.getElementById("match-submit-form");
  const subAvatar = document.getElementById("submit-curr-avatar");
  const subName = document.getElementById("submit-curr-name");
  const subId = document.getElementById("submit-curr-id");
  const submitBtn = document.getElementById("btn-submit-match");
  const oppSearch = document.getElementById("opponent-search-input");
  const oppToggle = document.getElementById("toggle-dropdown-btn");
  const notesInput = document.getElementById("match-notes");

  if (!AppState.currentUser) {
    if (loginPrompt) loginPrompt.classList.remove("hidden");
    if (matchForm) matchForm.classList.add("hidden");
    return;
  }

  if (loginPrompt) loginPrompt.classList.add("hidden");
  if (matchForm) matchForm.classList.remove("hidden");

  if (subAvatar) subAvatar.innerHTML = renderAvatarHTML(AppState.currentUser);
  if (subName) subName.textContent = AppState.currentUser.name;
  if (subId) subId.textContent = `ID: ${AppState.currentUser.studentId} • ${AppState.currentUser.department || "CUB"}`;

  const suspended = isCurrentUserBanned();
  if (matchForm) matchForm.classList.toggle("form-suspended", suspended);
  if (oppSearch) oppSearch.disabled = suspended;
  if (oppToggle) oppToggle.disabled = suspended;
  if (notesInput) notesInput.disabled = suspended;
  if (submitBtn && !submitBtn.classList.contains("is-submitting")) {
    submitBtn.disabled = suspended;
    submitBtn.classList.toggle("btn-disabled-suspended", suspended);
  }

  if (suspended) {
    clearSelectedOpponent();
  } else {
    renderOpponentsDropdown(oppSearch?.value || "");
  }
}

function renderOpponentsDropdown(filterText = "") {
  const list = document.getElementById("opponent-options-list");
  if (!list) return;

  const currentUid = AppState.currentUser?.uid;
  const filtered = AppState.players.filter(p => {
    if (p.uid === currentUid || p.isBanned === true || !isPlayerAccount(p)) return false;
    if (!filterText) return true;
    const q = filterText.toLowerCase();
    return (p.name || "").toLowerCase().includes(q) || (p.studentId || "").toLowerCase().includes(q);
  });

  if (filtered.length === 0) {
    list.innerHTML = `<div class="option-item" style="color:var(--text-dim); cursor:default;">No opponents found</div>`;
    return;
  }

  list.innerHTML = filtered.map(p => `
    <div class="option-item" data-opp-id="${p.uid}" data-opp-name="${escapeHtml(p.name)}" data-opp-studid="${escapeHtml(p.studentId)}" data-opp-avatar="${escapeHtml(p.avatar || "🎱")}" data-opp-photourl="${escapeHtml(p.photoURL || "")}">
      <div class="opt-info">
        <span class="opt-name">${escapeHtml(p.name)}</span>
        <span class="opt-id">${escapeHtml(p.studentId)} • ${escapeHtml(p.department || "")}</span>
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
        <p>You must be signed in with your Google account to approve or verify games.</p>
        <button type="button" class="btn-primary glow-btn" onclick="signInWithGoogle()">Sign In with Google</button>
      </div>
    `;
    if (inboxContainer) inboxContainer.innerHTML = authPrompt;
    if (sentContainer) sentContainer.innerHTML = authPrompt;
    if (inboxCountEl) inboxCountEl.textContent = "0";
    if (sentCountEl) sentCountEl.textContent = "0";
    return;
  }

  const myUid = AppState.currentUser.uid;

  const inboxMatches = AppState.matches.filter(m => {
    const st = normalizeMatchStatus(m.status);
    return getOpponentId(m) === myUid && (st === "pending" || st === "rejecting");
  });

  const sentMatches = AppState.matches.filter(m => getSubmitterId(m) === myUid);

  if (inboxCountEl) inboxCountEl.textContent = inboxMatches.length;
  if (sentCountEl) sentCountEl.textContent = sentMatches.length;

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
        const submitterId = getSubmitterId(match);
        const submitter = getPlayerById(submitterId) || {
          name: match.submitterName || "Player",
          studentId: match.submitterStudentId || "---"
        };
        const submitterName = submitter.name || match.submitterName || "Player";
        const submitterStudId = submitter.studentId || match.submitterStudentId || "---";
        const timeAgo = formatTimeAgo(toDateObj(match.createdAt));
        const submitterWon = getWinnerId(match) === submitterId;
        const isRejecting = normalizeMatchStatus(match.status) === "rejecting";

        const narrative = submitterWon
          ? `<strong>${escapeHtml(submitterName)}</strong> claims they <strong>won</strong> against you.`
          : `<strong>${escapeHtml(submitterName)}</strong> reported that <strong>you won</strong> against them!`;

        const impactBadge = submitterWon
          ? `<span class="claim-impact-badge impact-loss">-15 pts (Loss)</span>`
          : `<span class="claim-impact-badge impact-win">+20 pts for you</span>`;

        const topRightBadge = isRejecting
          ? `<span class="status-badge-pill status-rejecting" data-countdown-inbox="${match.id}">⏳ Rejecting in ${formatCountdown(match.rejectExpiresAt)}</span>`
          : `<span class="approval-time-badge">${timeAgo}</span>`;

        const suspended = isCurrentUserBanned();
        const disabledAttr = suspended ? 'disabled title="Account Suspended by Admin"' : "";
        const disabledCls = suspended ? "btn-disabled-suspended" : "";

        const actionsSection = isRejecting
          ? `
            <div class="approval-undo-row">
              <div class="undo-grace-note">Disputed • Rejection finalizes automatically when timer hits 00:00</div>
              <button type="button" class="btn-undo-reject ${disabledCls}" ${disabledAttr} onclick="undoRejectMatch('${match.id}')">
                <span>↩️ Undo Rejection</span>
              </button>
            </div>
          `
          : `
            <div class="approval-actions-row">
              <button type="button" class="btn-approve ${disabledCls}" ${disabledAttr} onclick="approveMatch('${match.id}')">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5">
                  <polyline points="20 6 9 17 4 12"/>
                </svg>
                <span>Approve Result</span>
              </button>
              <button type="button" class="btn-reject ${disabledCls}" ${disabledAttr} onclick="rejectMatch('${match.id}')">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">
                  <line x1="18" y1="6" x2="6" y2="18"/>
                  <line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
                <span>Dispute / Reject</span>
              </button>
            </div>
          `;

        return `
          <div class="approval-card ${isRejecting ? "is-rejecting" : "needs-action"}" data-match-id="${match.id}">
            <div class="approval-card-top">
              <div class="approval-sender-cluster">
                <div class="avatar-sm">${renderAvatarHTML(submitter)}</div>
                <div>
                  <strong>${escapeHtml(submitterName)}</strong>
                  <div class="lb-sub">ID: ${escapeHtml(submitterStudId)}</div>
                </div>
              </div>
              ${topRightBadge}
            </div>

            <div class="approval-claim-box">
              <div class="claim-narrative">${narrative}</div>
              ${impactBadge}
            </div>

            ${match.notes ? `<div style="font-size:0.78rem; color:var(--text-muted);">Note: "${escapeHtml(match.notes)}"</div>` : ""}

            ${actionsSection}
          </div>
        `;
      }).join("");
    }
  }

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
        const oppId = getOpponentId(match);
        const oppPlayer = getPlayerById(oppId);
        const oppName = oppPlayer?.name || match.opponentName || "Opponent";
        const oppStudId = oppPlayer?.studentId || match.opponentStudentId || "---";
        const timeAgo = formatTimeAgo(toDateObj(match.createdAt));
        const iClaimedWin = getWinnerId(match) === myUid;
        const st = normalizeMatchStatus(match.status);
        const isRejecting = st === "rejecting";

        let statusClass = "status-pending";
        let statusText = "Pending Opponent Approval";
        if (isApprovedMatchStatus(st)) {
          statusClass = "status-approved";
          statusText = "Approved (+20 / -15)";
        } else if (isRejecting) {
          statusClass = "status-rejecting";
          statusText = `Opponent disputed • Finalizing in ${formatCountdown(match.rejectExpiresAt)}`;
        } else if (st === "rejected") {
          statusClass = "status-rejected";
          statusText = "Disputed / Rejected";
        }

        const countdownAttr = isRejecting ? `data-countdown-sent="${match.id}"` : "";

        return `
          <div class="approval-card ${isRejecting ? "is-rejecting" : ""}">
            <div class="approval-card-top">
              <div>
                <strong>Against: ${escapeHtml(oppName)}</strong>
                <div class="lb-sub">ID: ${escapeHtml(oppStudId)}</div>
              </div>
              <span class="approval-time-badge">${timeAgo}</span>
            </div>

            <div class="approval-claim-box">
              <div class="claim-narrative">
                You reported: <strong>${iClaimedWin ? "I Won" : "Opponent Won"}</strong>
              </div>
              <span class="status-badge-pill ${statusClass}" ${countdownAttr}>${statusText}</span>
            </div>
          </div>
        `;
      }).join("");
    }
  }
}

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
  const logoutBtn = document.getElementById("btn-profile-logout");
  const profileAdminCard = document.getElementById("profile-admin-card");
  const profSparklineSlot = document.getElementById("prof-rating-sparkline-slot");
  if (profileAdminCard) profileAdminCard.classList.toggle("hidden", !isAnyAdmin());

  if (!AppState.currentUser) {
    if (profSparklineSlot) {
      profSparklineSlot.classList.add("hidden");
      profSparklineSlot.innerHTML = "";
    }
    if (pAvatar) pAvatar.textContent = "🎱";
    if (pRank) pRank.textContent = "#-";
    if (pName) pName.textContent = "Guest Student";
    if (pId) pId.textContent = "Sign in to view stats";
    if (pDept) pDept.textContent = "CUB Pool Ladder";
    if (pPoints) pPoints.textContent = "1000";
    if (pMatches) pMatches.textContent = "0";
    if (pWins) pWins.textContent = "0";
    if (pLosses) pLosses.textContent = "0";
    if (pWinrate) pWinrate.textContent = "0%";
    if (pWinrateBar) pWinrateBar.style.width = "0%";
    if (pHistoryCount) pHistoryCount.textContent = "0 games";
    if (logoutBtn) logoutBtn.classList.add("hidden");
    if (pHistoryContainer) {
      pHistoryContainer.innerHTML = `
        <div class="auth-gate-card">
          <div class="gate-icon">👤</div>
          <h3>Profile Locked</h3>
          <p>Please sign in with Google to view your personal match history and rank progression.</p>
          <button type="button" class="btn-primary glow-btn" onclick="signInWithGoogle()">Continue with Google</button>
        </div>
      `;
    }
    return;
  }

  if (logoutBtn) logoutBtn.classList.remove("hidden");

  const u = AppState.currentUser;
  const isFaculty = isFacultyAdmin() || !isPlayerAccount(u);

  if (isFaculty) {
    if (profSparklineSlot) {
      profSparklineSlot.classList.add("hidden");
      profSparklineSlot.innerHTML = "";
    }
    if (pAvatar) pAvatar.innerHTML = renderAvatarHTML(u);
    if (pRank) pRank.textContent = "PROCTOR";
    if (pName) pName.textContent = u.name;
    if (pId) pId.textContent = "Head of CSE & Proctor";
    if (pDept) pDept.textContent = "Faculty Admin";
    if (pPoints) pPoints.textContent = "—";
    if (pMatches) pMatches.textContent = "—";
    if (pWins) pWins.textContent = "—";
    if (pLosses) pLosses.textContent = "—";
    if (pWinrate) pWinrate.textContent = "Admin";
    if (pWinrateBar) pWinrateBar.style.width = "100%";
    if (pHistoryCount) pHistoryCount.textContent = "Oversight Mode";
    if (pHistoryContainer) {
      pHistoryContainer.innerHTML = `
        <div class="empty-state-card">
          <div class="empty-icon">🛡️</div>
          <h4>Faculty Proctor Account</h4>
          <p>Your account is excluded from student player rankings. Use the Admin tab to moderate campus matches and players.</p>
          <button type="button" class="btn-primary glow-btn" style="margin-top:0.85rem;" onclick="switchTab('admin')">Open Admin Panel</button>
        </div>
      `;
    }
    return;
  }

  const activeSorted = AppState.players
    .filter(p => p.isBanned !== true && isPlayerAccount(p))
    .sort((a, b) => (b.points || 0) - (a.points || 0));
  const myRank = u.isBanned ? 0 : (activeSorted.findIndex(p => p.uid === u.uid) + 1);
  const played = getMatchesPlayed(u);
  const wins = u.wins || 0;
  const losses = u.losses || 0;

  if (pAvatar) pAvatar.innerHTML = renderAvatarHTML(u);
  if (pRank) pRank.textContent = u.isBanned ? "BANNED" : `#${myRank > 0 ? myRank : "-"}`;
  if (pName) pName.textContent = u.name;
  if (pId) pId.textContent = `ID: ${u.studentId}`;
  if (pDept) pDept.textContent = u.department || "CUB Student";

  if (pPoints) pPoints.textContent = u.points;
  if (pMatches) pMatches.textContent = played;
  if (pWins) pWins.textContent = wins;
  if (pLosses) pLosses.textContent = losses;

  const winRate = played > 0 ? Math.round((wins / played) * 100) : 0;
  if (pWinrate) pWinrate.textContent = `${winRate}%`;
  if (pWinrateBar) pWinrateBar.style.width = `${winRate}%`;

  if (profSparklineSlot) {
    profSparklineSlot.classList.remove("hidden");
    profSparklineSlot.innerHTML = buildCompactRatingCardHTML(u, "sparkOwnGrad");
  }

  const myMatches = AppState.matches
    .filter(m => getSubmitterId(m) === u.uid || getOpponentId(m) === u.uid)
    .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));

  if (pHistoryCount) {
    pHistoryCount.textContent = `${myMatches.length} match${myMatches.length === 1 ? "" : "es"}`;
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
        const isSubmitter = getSubmitterId(m) === u.uid;
        const otherUid = isSubmitter ? getOpponentId(m) : getSubmitterId(m);
        const otherPlayer = getPlayerById(otherUid);
        const opponentName = otherPlayer?.name || (isSubmitter ? m.opponentName : m.submitterName) || "Opponent";
        const opponentStudId = otherPlayer?.studentId || (isSubmitter ? m.opponentStudentId : m.submitterStudentId) || "---";
        const timeAgo = formatTimeAgo(toDateObj(m.createdAt));
        const st = normalizeMatchStatus(m.status);

        let outcomeBadge = "";
        if (st === "pending") {
          outcomeBadge = `<span class="my-match-badge pending">⏳ Pending Verification</span>`;
        } else if (st === "rejecting") {
          outcomeBadge = `<span class="my-match-badge rejecting" data-countdown-profile="${m.id}">⏳ Rejecting (${formatCountdown(m.rejectExpiresAt)})</span>`;
        } else if (st === "rejected") {
          outcomeBadge = `<span class="my-match-badge lost">Disputed</span>`;
        } else {
          const didIWin = getWinnerId(m) === u.uid;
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

/* ===================================================================
   Render Protected Admin Panel
   =================================================================== */

function renderAdminPanel() {
  if (!isAnyAdmin()) return;

  const roleSubtitleEl = document.getElementById("admin-role-subtitle");
  const pendingTileEl = document.getElementById("admin-stat-pending-tile");
  const pendingSectionEl = document.getElementById("admin-pending-section");
  const historySectionEl = document.getElementById("admin-history-section");
  const demoSectionEl = document.getElementById("admin-demo-section");
  const dangerSectionEl = document.getElementById("admin-danger-section");

  const superAdmin = isSuperAdmin();
  const facultyAdmin = isFacultyAdmin();
  const studentAdmin = isStudentAdmin();
  const fullAdmin = isFullAdmin();

  if (roleSubtitleEl) {
    if (superAdmin) {
      roleSubtitleEl.textContent = "Super Admin • Full system control, match moderation, and Student Admin role management.";
    } else if (facultyAdmin) {
      roleSubtitleEl.textContent = "Faculty Admin (Head of CSE & Proctor) • Full match and player moderation.";
    } else {
      roleSubtitleEl.textContent = "Student Admin (Point Moderator) • Adjust player ratings (-20, +20, Set) for regular students.";
    }
  }

  // Student Admins only see Player Management (Point Controls)
  if (pendingTileEl) pendingTileEl.classList.toggle("hidden", studentAdmin);
  if (pendingSectionEl) pendingSectionEl.classList.toggle("hidden", studentAdmin);
  if (historySectionEl) historySectionEl.classList.toggle("hidden", studentAdmin);
  if (demoSectionEl) demoSectionEl.classList.toggle("hidden", studentAdmin);
  if (dangerSectionEl) dangerSectionEl.classList.toggle("hidden", studentAdmin);

  const statPendingEl = document.getElementById("admin-stat-pending");
  const statPlayersEl = document.getElementById("admin-stat-players");
  const pendingCountEl = document.getElementById("admin-pending-count");
  const playersCountEl = document.getElementById("admin-players-count");
  const pendingListEl = document.getElementById("admin-pending-matches-list");
  const historyListEl = document.getElementById("admin-history-matches-list");
  const historyCountEl = document.getElementById("admin-history-count");
  const playersListEl = document.getElementById("admin-players-list");
  const searchVal = (document.getElementById("admin-player-search")?.value || "").trim().toLowerCase();

  const pendingMatches = AppState.matches.filter(m => {
    const st = normalizeMatchStatus(m.status);
    return st === "pending" || st === "rejecting";
  });

  const resolvedMatches = AppState.matches
    .filter(m => {
      const st = normalizeMatchStatus(m.status);
      return st === "approved" || st === "verified" || st === "rejected";
    })
    .sort((a, b) => toMillis(b.createdAt || b.approvedAt) - toMillis(a.createdAt || a.approvedAt));

  const visiblePlayerPool = AppState.players.filter(p => {
    if (studentAdmin) {
      const pEmail = (p.email || "").toLowerCase();
      return pEmail !== SUPER_ADMIN_EMAIL && pEmail !== FACULTY_ADMIN_EMAIL && isPlayerAccount(p);
    }
    return isPlayerAccount(p) || (p.email || "").toLowerCase() === FACULTY_ADMIN_EMAIL;
  });

  const bannedCount = visiblePlayerPool.filter(p => p.isBanned === true && isPlayerAccount(p)).length;
  const registeredPlayerCount = AppState.players.filter(p => isPlayerAccount(p)).length;

  if (statPendingEl) statPendingEl.textContent = pendingMatches.length;
  if (statPlayersEl) statPlayersEl.textContent = registeredPlayerCount;
  if (pendingCountEl) pendingCountEl.textContent = `${pendingMatches.length} pending`;
  if (historyCountEl) historyCountEl.textContent = `${resolvedMatches.length} match${resolvedMatches.length === 1 ? "" : "es"}`;
  if (playersCountEl) {
    playersCountEl.textContent = bannedCount > 0
      ? `${visiblePlayerPool.length} accounts (${bannedCount} banned)`
      : `${visiblePlayerPool.length} accounts`;
  }

  // Render All Pending Matches Across Campus (Full Admin only)
  if (pendingListEl && fullAdmin) {
    if (pendingMatches.length === 0) {
      pendingListEl.innerHTML = `
        <div class="empty-state-card">
          <div class="empty-icon">🛡️</div>
          <h4>No Pending Matches</h4>
          <p>All campus match submissions have been verified or cleared.</p>
        </div>
      `;
    } else {
      pendingListEl.innerHTML = pendingMatches.map(match => {
        const subId = getSubmitterId(match);
        const oppId = getOpponentId(match);
        const winId = getWinnerId(match);
        const subName = getPlayerById(subId)?.name || match.submitterName || "Submitter";
        const oppName = getPlayerById(oppId)?.name || match.opponentName || "Opponent";
        const winName = getPlayerById(winId)?.name || match.winnerName || (winId === subId ? subName : oppName);
        const st = normalizeMatchStatus(match.status);
        const timeAgo = formatTimeAgo(toDateObj(match.createdAt));

        return `
          <div class="approval-card needs-action">
            <div class="approval-card-top">
              <div>
                <strong>${escapeHtml(subName)} vs ${escapeHtml(oppName)}</strong>
                <div class="lb-sub">Submitted by ${escapeHtml(subName)} • ${timeAgo}</div>
              </div>
              <span class="status-badge-pill ${st === "rejecting" ? "status-rejecting" : "status-pending"}">
                ${st === "rejecting" ? "Disputed (Grace)" : "Pending"}
              </span>
            </div>

            <div class="approval-claim-box">
              <div class="claim-narrative">
                Claimed Winner: <strong>${escapeHtml(winName)}</strong> (+20 / -15)
              </div>
            </div>

            ${match.notes ? `<div style="font-size:0.78rem; color:var(--text-muted);">Note: "${escapeHtml(match.notes)}"</div>` : ""}

            <div class="approval-actions-row">
              <button type="button" class="btn-approve" onclick="adminForceApprove('${match.id}')">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5">
                  <polyline points="20 6 9 17 4 12"/>
                </svg>
                <span>Force Approve (+20 / -15)</span>
              </button>
              <button type="button" class="btn-reject" onclick="adminDeleteMatch('${match.id}')">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">
                  <polyline points="3 6 5 6 21 6"/>
                  <path d="M19 6l-1 14H6L5 6"/>
                </svg>
                <span>Delete Match</span>
              </button>
            </div>
          </div>
        `;
      }).join("");
    }
  }

  // Render Verified & Resolved Matches History Manager (Full Admin only)
  if (historyListEl && fullAdmin) {
    if (resolvedMatches.length === 0) {
      historyListEl.innerHTML = `
        <div class="empty-state-card">
          <div class="empty-icon">📋</div>
          <h4>No Resolved Matches</h4>
          <p>Approved and rejected matches will appear here for admin moderation.</p>
        </div>
      `;
    } else {
      historyListEl.innerHTML = resolvedMatches.map(match => {
        const subId = getSubmitterId(match);
        const oppId = getOpponentId(match);
        const winId = getWinnerId(match);
        const loseId = getLoserId(match);
        const winName = getPlayerById(winId)?.name || match.winnerName || (winId === subId ? match.submitterName : match.opponentName) || "Winner";
        const loseName = getPlayerById(loseId)?.name || match.loserName || (loseId === oppId ? match.opponentName : match.submitterName) || "Loser";
        const st = normalizeMatchStatus(match.status);
        const isApproved = isApprovedMatchStatus(st);
        const timeAgo = formatTimeAgo(toDateObj(match.createdAt || match.approvedAt));

        return `
          <div class="approval-card admin-history-card">
            <div class="approval-card-top">
              <div>
                <strong>${escapeHtml(winName)} <span style="font-weight:500; color:var(--text-muted);">vs.</span> ${escapeHtml(loseName)}</strong>
                <div class="lb-sub">${escapeHtml(match.notes || "Campus match")} • ${timeAgo}</div>
              </div>
              <span class="status-badge-pill ${isApproved ? "status-approved" : "status-rejected"}">
                ${isApproved ? "Approved (+20 / -15)" : "Rejected"}
              </span>
            </div>

            <div class="admin-history-actions">
              ${isApproved ? `
                <button type="button" class="btn-admin-revert-del" onclick="adminDeleteMatchAndRevert('${match.id}')">
                  ↩️ Delete &amp; Revert Stats
                </button>
              ` : ""}
              <button type="button" class="btn-admin-del-only" onclick="adminDeleteMatch('${match.id}')">
                🗑️ Delete Only
              </button>
            </div>
          </div>
        `;
      }).join("");
    }
  }

  // Render Registered Players for Moderation
  if (playersListEl) {
    const filteredPlayers = visiblePlayerPool.filter(p => {
      if (!searchVal) return true;
      return (
        (p.name || "").toLowerCase().includes(searchVal) ||
        (p.studentId || "").toLowerCase().includes(searchVal) ||
        (p.email || "").toLowerCase().includes(searchVal)
      );
    });

    if (filteredPlayers.length === 0) {
      playersListEl.innerHTML = `
        <div class="empty-state-card">
          <div class="empty-icon">🔍</div>
          <h4>No Matching Accounts</h4>
          <p>No player accounts matched your filter.</p>
        </div>
      `;
    } else {
      playersListEl.innerHTML = filteredPlayers.map(p => {
        const pEmail = (p.email || "").toLowerCase();
        const isSelf = p.uid === AppState.currentUser?.uid;
        const isTargetSuper = pEmail === SUPER_ADMIN_EMAIL;
        const isTargetFaculty = pEmail === FACULTY_ADMIN_EMAIL || !isPlayerAccount(p);
        const isTargetStudentAdmin = !isTargetSuper && !isTargetFaculty && p.isStudentAdmin === true;
        const banned = p.isBanned === true;

        // Protection check for Faculty viewing Super Admin
        const isProtectedFromMe = facultyAdmin && isTargetSuper;

        const roleBadges = [
          p.isDemo === true || (p.uid || "").startsWith("demo_") ? `<span class="admin-role-pill demo-tag">[DEMO]</span>` : "",
          isTargetSuper ? `<span class="admin-role-pill super">Super Admin</span>` : "",
          isTargetFaculty ? `<span class="admin-role-pill faculty">Faculty • Proctor</span>` : "",
          isTargetStudentAdmin ? `<span class="admin-role-pill student-mod">Point Admin</span>` : "",
          banned ? `<span class="admin-banned-pill">BANNED</span>` : ""
        ].join("");

        const subDetails = isTargetFaculty
          ? `${escapeHtml(p.department || "Head of CSE • Proctor")} • Non-Player`
          : `${escapeHtml(p.studentId || "---")} • ${escapeHtml(p.department || "CUB")} • ${p.wins || 0}W-${p.losses || 0}L`;

        let actionsHTML = "";
        if (!isProtectedFromMe && !isTargetFaculty) {
          const pointControlsHTML = `
            <div class="admin-points-controls">
              <button type="button" class="btn-admin-delta minus" onclick="adminAdjustPoints('${p.uid}', -20)">-20</button>
              <button type="button" class="btn-admin-delta plus" onclick="adminAdjustPoints('${p.uid}', 20)">+20</button>
              <div class="admin-custom-pts-wrap">
                <input type="number" min="0" class="admin-custom-pts-input" id="admin-custom-pts-${p.uid}" placeholder="${p.points}">
                <button type="button" class="btn-admin-set" onclick="adminSetCustomPoints('${p.uid}')">Set</button>
              </div>
            </div>
          `;

          const superPromoteBtn = superAdmin && !isTargetSuper && isPlayerAccount(p)
            ? `<button type="button" class="${isTargetStudentAdmin ? "btn-admin-demote" : "btn-admin-promote"}" onclick="adminToggleStudentAdmin('${p.uid}')">${isTargetStudentAdmin ? "Remove Admin" : "Make Point Admin"}</button>`
            : "";

          const fullAdminModerationHTML = fullAdmin
            ? `
              <div class="admin-moderation-btns">
                ${superPromoteBtn}
                <button type="button" class="btn-admin-reset-stats" onclick="adminResetPlayerStats('${p.uid}')">Reset Stats</button>
                ${isSelf ? "" : `
                  <button type="button" class="${banned ? "btn-admin-unban" : "btn-admin-ban"}" onclick="adminToggleBanPlayer('${p.uid}')">
                    ${banned ? "Unban" : "Ban"}
                  </button>
                `}
                ${(p.isDemo === true || (p.uid || "").startsWith("demo_")) ? `
                  <button type="button" class="btn-admin-delete-demo-user" onclick="adminDeleteDemoPlayer('${p.uid}')">
                    Delete Demo
                  </button>
                ` : ""}
              </div>
            `
            : "";

          actionsHTML = `
            <div class="admin-player-actions">
              ${pointControlsHTML}
              ${fullAdminModerationHTML}
            </div>
          `;
        }

        return `
          <div class="admin-player-row ${banned ? "is-banned-row" : ""}">
            <div class="admin-player-top">
              <div class="admin-player-meta">
                <div class="avatar-sm">${renderAvatarHTML(p)}</div>
                <div style="min-width:0;">
                  <div class="admin-player-name-row">
                    <strong>${escapeHtml(p.name)}</strong>
                    ${roleBadges}
                  </div>
                  <div class="lb-sub">${subDetails}</div>
                  <div class="lb-sub" style="font-size:0.68rem;">${escapeHtml(p.email || "")}</div>
                </div>
              </div>
              <div class="admin-player-pts">${isTargetFaculty ? "Proctor" : `${p.points} pts`}</div>
            </div>
            ${actionsHTML}
          </div>
        `;
      }).join("");
    }
  }
}

function updateBadgeCounters() {
  const badgeElements = document.querySelectorAll(".approval-badge-count");
  if (!AppState.currentUser) {
    badgeElements.forEach(el => { el.style.display = "none"; });
    return;
  }

  const pendingApprovalsCount = AppState.matches.filter(m => {
    const st = normalizeMatchStatus(m.status);
    return getOpponentId(m) === AppState.currentUser.uid && (st === "pending" || st === "rejecting");
  }).length;

  badgeElements.forEach(el => {
    if (pendingApprovalsCount > 0) {
      el.textContent = pendingApprovalsCount;
      el.style.display = "inline-flex";
    } else {
      el.style.display = "none";
    }
  });
}

function switchTab(tabId) {
  if (tabId === "admin" && !isAnyAdmin()) {
    showToast("Access denied: Admin privileges required.", "error");
    tabId = "leaderboard";
  }

  AppState.activeTab = tabId;

  document.querySelectorAll(".view-section").forEach(sec => {
    sec.classList.remove("active");
  });
  const targetView = document.getElementById(`view-${tabId}`);
  if (targetView) targetView.classList.add("active");

  document.querySelectorAll(".desktop-nav .nav-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.tab === tabId);
  });

  document.querySelectorAll(".mobile-bottom-nav .m-nav-item").forEach(item => {
    item.classList.toggle("active", item.dataset.tab === tabId);
  });

  window.scrollTo({ top: 0 });

  if (tabId === "approvals") renderApprovals();
  if (tabId === "profile") renderProfile();
  if (tabId === "submit-match") renderSubmitMatchView();
  if (tabId === "leaderboard") renderLeaderboard();
  if (tabId === "stats") renderStats();
  if (tabId === "admin") renderAdminPanel();
}

/* ===================================================================
   Modals
   =================================================================== */

function openLoginModal() {
  const modal = document.getElementById("modal-login");
  if (modal) modal.classList.remove("hidden");
}

function openOnboardingModal(userData) {
  pendingOnboardingData = userData;
  const modal = document.getElementById("modal-onboarding");
  const avatarEl = document.getElementById("onboard-google-avatar");
  const nameInput = document.getElementById("onboard-name");
  const idInput = document.getElementById("onboard-student-id");
  const deptSelect = document.getElementById("onboard-dept");

  if (avatarEl) {
    avatarEl.innerHTML = userData.photoURL ? renderAvatarHTML(userData) : "👤";
  }
  if (nameInput) nameInput.value = userData.name || "";
  if (idInput) idInput.value = "";
  if (deptSelect) deptSelect.value = "";

  if (modal) modal.classList.remove("hidden");
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.classList.add("hidden");
}

/* ===================================================================
   Public Player Profile & 3D Compact-to-Expanded Rating Analytics
   =================================================================== */

let activeAnalyticsUid = null;
let activeAnalyticsFilter = "all";

function formatShortDate(dateObj) {
  try {
    return dateObj.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

function computePlayerRatingHistory(player) {
  const activePlayers = AppState.players
    .filter(p => p.isBanned !== true && isPlayerAccount(p))
    .sort((a, b) => {
      if ((b.points || 0) !== (a.points || 0)) return (b.points || 0) - (a.points || 0);
      const aPlayed = getMatchesPlayed(a);
      const bPlayed = getMatchesPlayed(b);
      const aRate = aPlayed > 0 ? (a.wins || 0) / aPlayed : 0;
      const bRate = bPlayed > 0 ? (b.wins || 0) / bPlayed : 0;
      return bRate - aRate;
    });

  const campusRankIdx = activePlayers.findIndex(p => p.uid === player.uid);
  const campusRank = campusRankIdx >= 0 ? campusRankIdx + 1 : 0;
  const totalCampusPlayers = activePlayers.length;

  const deptCode = normalizeDepartmentCode(player.department);
  const deptPeers = activePlayers.filter(p => normalizeDepartmentCode(p.department) === deptCode);
  const deptRankIdx = deptPeers.findIndex(p => p.uid === player.uid);
  const deptRank = deptRankIdx >= 0 ? deptRankIdx + 1 : 0;

  const playerMatches = AppState.matches
    .filter(m => isApprovedMatchStatus(m.status) && (getWinnerId(m) === player.uid || getLoserId(m) === player.uid))
    .sort((a, b) => toMillis(a.approvedAt || a.createdAt) - toMillis(b.approvedAt || b.createdAt));

  const currentRating = typeof player.points === "number" ? player.points : 1000;
  const matchEvents = playerMatches.map(m => {
    const isWin = getWinnerId(m) === player.uid;
    const oppUid = isWin ? getLoserId(m) : getWinnerId(m);
    const oppPlayer = getPlayerById(oppUid);
    const opponentName = oppPlayer?.name || (isWin ? m.loserName : m.winnerName) || "Opponent";
    const winDelta = typeof m.winnerDelta === "number" && m.winnerDelta > 0
      ? m.winnerDelta
      : (typeof m.pointsDelta === "number" && m.pointsDelta > 0 ? m.pointsDelta : 20);
    const loseDelta = typeof m.loserDelta === "number" && m.loserDelta < 0 ? m.loserDelta : -15;
    const delta = isWin ? winDelta : loseDelta;
    const dateObj = toDateObj(m.approvedAt || m.createdAt);
    return {
      matchId: m.id,
      isWin,
      delta,
      opponentUid: oppUid,
      opponentName,
      dateObj,
      dateStr: formatShortDate(dateObj),
      notes: m.notes || "Ranked match"
    };
  });

  const series = [{
    rating: 1000,
    delta: 0,
    opponentName: "Starting Rating",
    dateStr: "Start",
    isWin: null
  }];

  const loggedNet = matchEvents.reduce((acc, ev) => acc + ev.delta, 0);
  const targetNet = currentRating - 1000;
  const unloggedOffset = targetNet - loggedNet;

  if (matchEvents.length === 0) {
    series.push({
      rating: currentRating,
      delta: targetNet,
      opponentName: "Current Rating",
      dateStr: "Now",
      isWin: targetNet > 0 ? true : (targetNet < 0 ? false : null)
    });
  } else {
    let running = 1000;
    matchEvents.forEach((ev, idx) => {
      // Smoothly incorporate any pre-existing rating offset across match milestones
      const stepShare = Math.round(((idx + 1) / matchEvents.length) * unloggedOffset) -
        Math.round((idx / matchEvents.length) * unloggedOffset);
      running = Math.max(0, running + ev.delta + stepShare);
      series.push({
        rating: idx === matchEvents.length - 1 ? currentRating : running,
        delta: ev.delta,
        opponentName: ev.opponentName,
        dateStr: ev.dateStr,
        isWin: ev.isWin
      });
    });
  }

  const highestRating = Math.max(currentRating, ...series.map(s => s.rating));
  const wins = typeof player.wins === "number" ? player.wins : matchEvents.filter(e => e.isWin).length;
  const losses = typeof player.losses === "number" ? player.losses : matchEvents.filter(e => !e.isWin).length;
  const totalPlayed = Math.max(getMatchesPlayed(player), wins + losses);

  return {
    player,
    currentRating,
    netDelta: currentRating - 1000,
    highestRating,
    campusRank,
    totalCampusPlayers,
    deptRank,
    deptCode,
    wins,
    losses,
    totalPlayed,
    series,
    verifiedMatches: [...matchEvents].reverse()
  };
}

function buildRatingBezierPath(points, minY = null, maxY = null) {
  if (!points || points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;

  const clampY = (y) => {
    if (minY !== null && maxY !== null) {
      return Math.max(minY, Math.min(maxY, y));
    }
    return y;
  };

  if (points.length === 2) {
    const p0 = points[0];
    const p1 = points[1];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const wave = Math.abs(dy) < 2 ? 4 : dy * 0.12;
    const cp1x = p0.x + dx * 0.38;
    const cp1y = clampY(p0.y + wave);
    const cp2x = p0.x + dx * 0.62;
    const cp2y = clampY(p1.y - wave);
    return `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }

  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  const tension = 0.24;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];

    let cp1x = p1.x + (p2.x - p0.x) * tension;
    let cp1y = p1.y + (p2.y - p0.y) * tension;
    let cp2x = p2.x - (p3.x - p1.x) * tension;
    let cp2y = p2.y - (p3.y - p1.y) * tension;

    // For 3-point series with monotone steps, add subtle graceful S-curve easing
    if (points.length === 3) {
      const segDx = p2.x - p1.x;
      cp1x = p1.x + segDx * 0.4;
      cp2x = p2.x - segDx * 0.4;
    }

    cp1y = clampY(cp1y);
    cp2y = clampY(cp2y);
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function buildCompactRatingCardHTML(player, gradientId = "sparkCrimsonGrad") {
  const stats = computePlayerRatingHistory(player);
  const delta = stats.netDelta;
  const deltaClass = delta > 0 ? "is-up" : (delta < 0 ? "is-down" : "is-flat");
  const deltaText = delta > 0 ? `↑ ${delta}` : (delta < 0 ? `↓ ${Math.abs(delta)}` : "0");

  const W = 320;
  const H = 62;
  const padY = 8;
  const ratings = stats.series.map(s => s.rating);
  let minR = Math.min(...ratings);
  let maxR = Math.max(...ratings);
  if (minR === maxR) {
    minR -= 20;
    maxR += 20;
  }

  const maxIdx = Math.max(1, stats.series.length - 1);
  const coords = stats.series.map((pt, idx) => {
    const x = (idx / maxIdx) * W;
    const y = padY + (H - padY * 2) - ((pt.rating - minR) / (maxR - minR)) * (H - padY * 2);
    return { x, y };
  });

  const lineD = buildRatingBezierPath(coords, padY, H - padY);
  const areaD = `${lineD} L ${W} ${H} L 0 ${H} Z`;

  return `
    <button type="button" class="rating-3d-card" onclick="openRatingAnalytics('${player.uid}')" aria-label="View ${escapeHtml(player.name)} 8-Ball Rating Analytics">
      <div class="rating-3d-top">
        <div class="rating-3d-left">
          <div class="rating-3d-ball-badge"><span>8</span></div>
          <div>
            <span class="rating-3d-label">8-Ball Rating</span>
            <div class="rating-3d-score-row">
              <span class="rating-3d-value">${stats.currentRating}</span>
              <span class="rating-3d-delta ${deltaClass}">${deltaText}</span>
            </div>
          </div>
        </div>
        <span class="rating-3d-expand-btn" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
            <line x1="7" y1="17" x2="17" y2="7"/>
            <polyline points="8 7 17 7 17 16"/>
          </svg>
        </span>
      </div>
      <div class="rating-3d-sparkline-wrap">
        <svg class="rating-3d-sparkline-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#9E1B34" stop-opacity="0.24"/>
              <stop offset="100%" stop-color="#9E1B34" stop-opacity="0.01"/>
            </linearGradient>
          </defs>
          <path d="${areaD}" fill="url(#${gradientId})" />
          <path d="${lineD}" fill="none" stroke="#9E1B34" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
      </div>
    </button>
  `;
}

function openPublicPlayerProfile(uid) {
  if (!uid) return;
  const player = getPlayerById(uid);
  if (!player || !isPlayerAccount(player)) return;

  const stats = computePlayerRatingHistory(player);
  const avatarEl = document.getElementById("pub-prof-avatar");
  const rankEl = document.getElementById("pub-prof-rank");
  const nameEl = document.getElementById("pub-prof-name");
  const idEl = document.getElementById("pub-prof-id");
  const deptEl = document.getElementById("pub-prof-dept");
  const sparkSlot = document.getElementById("pub-prof-rating-sparkline-slot");
  const histCountEl = document.getElementById("pub-prof-history-count");
  const histListEl = document.getElementById("pub-prof-history-list");

  if (avatarEl) avatarEl.innerHTML = renderAvatarHTML(player);
  if (rankEl) rankEl.textContent = stats.campusRank > 0 ? `#${stats.campusRank}` : "#-";
  if (nameEl) nameEl.textContent = player.name || "CUB Player";
  if (idEl) idEl.textContent = `ID: ${player.studentId || "---"}`;
  if (deptEl) deptEl.textContent = stats.deptCode;
  if (sparkSlot) sparkSlot.innerHTML = buildCompactRatingCardHTML(player, "sparkPubGrad");

  const recentMatches = stats.verifiedMatches.slice(0, 8);
  if (histCountEl) {
    histCountEl.textContent = `${stats.verifiedMatches.length} match${stats.verifiedMatches.length === 1 ? "" : "es"}`;
  }

  if (histListEl) {
    if (recentMatches.length === 0) {
      histListEl.innerHTML = `
        <div class="empty-state-card" style="padding: 1.2rem;">
          <p style="margin:0;">No verified matches recorded yet.</p>
        </div>
      `;
    } else {
      histListEl.innerHTML = recentMatches.map(m => `
        <div class="ra-match-row">
          <div class="ra-match-left">
            <span class="ra-result-pill ${m.isWin ? "win" : "loss"}">${m.isWin ? "WIN" : "LOSS"}</span>
            <div style="min-width:0;">
              <div class="ra-match-opp">vs ${escapeHtml(m.opponentName)}</div>
              <div class="ra-match-date">${escapeHtml(m.dateStr)} • ${escapeHtml(m.notes)}</div>
            </div>
          </div>
          <span class="ra-match-delta ${m.isWin ? "win" : "loss"}">${m.isWin ? `+${m.delta} pts` : `${m.delta} pts`}</span>
        </div>
      `).join("");
    }
  }

  const modal = document.getElementById("modal-public-profile");
  if (modal) modal.classList.remove("hidden");
}

function hideRatingAnalyticsTooltip() {
  const tooltip = document.getElementById("ra-chart-tooltip");
  if (tooltip) tooltip.classList.add("hidden");
  document.querySelectorAll(".ra-node-circle.is-selected").forEach(el => el.classList.remove("is-selected"));
}

function showRatingAnalyticsTooltip(nodeEl) {
  const tooltip = document.getElementById("ra-chart-tooltip");
  const stage = document.getElementById("ra-chart-stage");
  if (!tooltip || !stage || !nodeEl) return;

  document.querySelectorAll(".ra-node-circle.is-selected").forEach(el => el.classList.remove("is-selected"));
  nodeEl.classList.add("is-selected");

  const opp = nodeEl.dataset.opp;
  const dateStr = nodeEl.dataset.date;
  const rating = nodeEl.dataset.rating;
  const deltaText = nodeEl.dataset.delta;

  tooltip.innerHTML = `
    <div class="dept-tooltip-head">${escapeHtml(opp)}</div>
    <div class="dept-tooltip-meta">${escapeHtml(dateStr)} • ${escapeHtml(deltaText)}</div>
    <div class="dept-tooltip-pts">${escapeHtml(rating)} pts</div>
  `;

  const stageRect = stage.getBoundingClientRect();
  const nodeRect = nodeEl.getBoundingClientRect();
  const relX = nodeRect.left - stageRect.left + nodeRect.width / 2;
  const relY = nodeRect.top - stageRect.top;

  tooltip.style.left = `${Math.max(70, Math.min(stageRect.width - 70, relX))}px`;
  tooltip.style.top = `${Math.max(54, relY)}px`;
  tooltip.classList.remove("hidden");
}

function openRatingAnalytics(uid) {
  if (!uid) return;
  const player = getPlayerById(uid);
  if (!player || !isPlayerAccount(player)) return;

  activeAnalyticsUid = uid;
  activeAnalyticsFilter = "all";

  document.querySelectorAll("#ra-filter-pills .ra-filter-pill").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.raFilter === "all");
  });

  renderRatingAnalyticsModal();
  const modal = document.getElementById("modal-rating-analytics");
  if (modal) modal.classList.remove("hidden");
}

function renderRatingAnalyticsModal() {
  if (!activeAnalyticsUid) return;
  const player = getPlayerById(activeAnalyticsUid);
  if (!player) return;

  const stats = computePlayerRatingHistory(player);
  const delta = stats.netDelta;
  const deltaText = delta > 0 ? `↑ ${delta}` : (delta < 0 ? `↓ ${Math.abs(delta)}` : "0");
  const deltaClass = delta > 0 ? "is-up" : (delta < 0 ? "is-down" : "is-flat");

  const subEl = document.getElementById("ra-player-sub");
  const ptsEl = document.getElementById("ra-current-pts");
  const deltaEl = document.getElementById("ra-net-delta");
  const highestEl = document.getElementById("ra-highest-rating");
  const campusRankEl = document.getElementById("ra-campus-rank");
  const deptRankEl = document.getElementById("ra-dept-rank");

  const statMatchesEl = document.getElementById("ra-stat-matches");
  const statWinsEl = document.getElementById("ra-stat-wins");
  const statLossesEl = document.getElementById("ra-stat-losses");
  const statWinPctEl = document.getElementById("ra-stat-win-pct");
  const statLossPctEl = document.getElementById("ra-stat-loss-pct");

  if (subEl) subEl.textContent = `${player.name} • ${stats.deptCode}`;
  if (ptsEl) ptsEl.textContent = stats.currentRating;
  if (deltaEl) {
    deltaEl.textContent = deltaText;
    deltaEl.className = `ra-net-delta rating-3d-delta ${deltaClass}`;
  }

  if (highestEl) highestEl.textContent = stats.highestRating;
  if (campusRankEl) {
    campusRankEl.textContent = stats.campusRank > 0
      ? `#${stats.campusRank} / ${stats.totalCampusPlayers}`
      : `#- / ${stats.totalCampusPlayers}`;
  }
  if (deptRankEl) {
    deptRankEl.textContent = stats.deptRank > 0 ? `#${stats.deptRank} in ${stats.deptCode}` : stats.deptCode;
  }

  const winPct = stats.totalPlayed > 0 ? Math.round((stats.wins / stats.totalPlayed) * 100) : 0;
  const lossPct = stats.totalPlayed > 0 ? Math.round((stats.losses / stats.totalPlayed) * 100) : 0;
  if (statMatchesEl) statMatchesEl.textContent = stats.totalPlayed;
  if (statWinsEl) statWinsEl.textContent = stats.wins;
  if (statLossesEl) statLossesEl.textContent = stats.losses;
  if (statWinPctEl) statWinPctEl.textContent = `${winPct}%`;
  if (statLossPctEl) statLossPctEl.textContent = `${lossPct}%`;

  // Render full area-gradient chart
  hideRatingAnalyticsTooltip();
  const svgWrap = document.getElementById("ra-chart-svg-wrap");
  if (svgWrap) {
    const W = 540;
    const H = 215;
    const padL = 46;
    const padR = 16;
    const padT = 16;
    const padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const ratings = stats.series.map(s => s.rating);
    let minVal = Math.min(1000, ...ratings);
    let maxVal = Math.max(1000, ...ratings);
    if (minVal === maxVal) {
      minVal = Math.max(0, minVal - 40);
      maxVal += 40;
    } else {
      const span = maxVal - minVal;
      minVal = Math.max(0, Math.floor((minVal - span * 0.14) / 10) * 10);
      maxVal = Math.ceil((maxVal + span * 0.14) / 10) * 10;
    }

    const maxIdx = Math.max(1, stats.series.length - 1);
    const coords = stats.series.map((pt, idx) => {
      const x = padL + (idx / maxIdx) * plotW;
      const y = padT + plotH - ((pt.rating - minVal) / (maxVal - minVal)) * plotH;
      return { x, y, pt };
    });

    const yGrid = [];
    for (let i = 0; i <= 4; i++) {
      const ratio = i / 4;
      const y = padT + plotH - ratio * plotH;
      const val = Math.round(minVal + ratio * (maxVal - minVal));
      yGrid.push(`
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="rgba(158, 27, 52, 0.1)" stroke-dasharray="3 4"/>
        <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#475569" font-size="10.5" font-weight="600">${val}</text>
      `);
    }

    const xTickIndices = stats.series.length <= 5
      ? stats.series.map((_, i) => i)
      : Array.from(new Set([0, Math.round(maxIdx * 0.33), Math.round(maxIdx * 0.66), maxIdx]));

    const xLabels = xTickIndices.map(idx => {
      const c = coords[idx];
      return `<text x="${c.x.toFixed(1)}" y="${H - 8}" text-anchor="middle" fill="#64748B" font-size="10.5" font-weight="600">${escapeHtml(c.pt.dateStr)}</text>`;
    });

    const lineD = buildRatingBezierPath(coords, padT, padT + plotH);
    const baseLineY = (padT + plotH).toFixed(1);
    const areaD = `${lineD} L ${coords[coords.length - 1].x.toFixed(1)} ${baseLineY} L ${coords[0].x.toFixed(1)} ${baseLineY} Z`;

    const nodesSvg = coords.map(c => {
      const dTxt = c.pt.isWin === true
        ? `+${c.pt.delta} pts (Win)`
        : (c.pt.isWin === false ? `${c.pt.delta} pts (Loss)` : "Baseline");
      return `
        <circle class="ra-node-circle"
                cx="${c.x.toFixed(1)}"
                cy="${c.y.toFixed(1)}"
                r="4.5"
                fill="#9E1B34"
                stroke="#FFFFFF"
                stroke-width="2"
                data-opp="${escapeHtml(c.pt.opponentName)}"
                data-date="${escapeHtml(c.pt.dateStr)}"
                data-rating="${c.pt.rating}"
                data-delta="${escapeHtml(dTxt)}" />
      `;
    }).join("");

    svgWrap.innerHTML = `
      <svg class="ra-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="8-Ball rating progression chart">
        <defs>
          <linearGradient id="raAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#9E1B34" stop-opacity="0.25"/>
            <stop offset="100%" stop-color="#9E1B34" stop-opacity="0.01"/>
          </linearGradient>
        </defs>
        ${yGrid.join("")}
        ${xLabels.join("")}
        <path d="${areaD}" fill="url(#raAreaGrad)" />
        <path d="${lineD}" fill="none" stroke="#9E1B34" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />
        ${nodesSvg}
      </svg>
    `;
  }

  // Render filtered match list
  const listEl = document.getElementById("ra-match-list");
  if (listEl) {
    const filtered = stats.verifiedMatches.filter(m => {
      if (activeAnalyticsFilter === "wins") return m.isWin;
      if (activeAnalyticsFilter === "losses") return !m.isWin;
      return true;
    });

    if (filtered.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state-card" style="padding: 1.15rem;">
          <p style="margin:0;">No ${activeAnalyticsFilter === "all" ? "verified" : activeAnalyticsFilter} matches found.</p>
        </div>
      `;
    } else {
      listEl.innerHTML = filtered.map(m => `
        <div class="ra-match-row">
          <div class="ra-match-left">
            <span class="ra-result-pill ${m.isWin ? "win" : "loss"}">${m.isWin ? "WIN" : "LOSS"}</span>
            <div style="min-width:0;">
              <div class="ra-match-opp">vs ${escapeHtml(m.opponentName)}</div>
              <div class="ra-match-date">${escapeHtml(m.dateStr)} • ${escapeHtml(m.notes)}</div>
            </div>
          </div>
          <span class="ra-match-delta ${m.isWin ? "win" : "loss"}">${m.isWin ? `+${m.delta} pts` : `${m.delta} pts`}</span>
        </div>
      `).join("");
    }
  }
}

async function cancelOnboardingAndSignOut() {
  closeModal("modal-onboarding");
  pendingOnboardingData = null;
  if (auth.currentUser) {
    try {
      await signOut(auth);
    } catch (err) {
      console.warn("Sign out on onboarding cancel failed:", err);
    }
  }
  showToast("Registration cancelled. Sign in with Google when ready.", "info");
}

/* ===================================================================
   Toast Notification System & Utilities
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
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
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
  // 1. Instant Offline-First Cache Hydration (zero loading delay)
  hydrateFromLocalCache();
  updateOfflineIndicator();
  renderApp();

  // 2. Start incremental Firestore delta sync & Firebase Auth listeners
  startFirestoreListeners();
  initAuthListener();

  window.addEventListener("online", () => {
    updateOfflineIndicator();
    startFirestoreListeners();
    showToast("Back online! Syncing latest rankings...", "success");
  });

  window.addEventListener("offline", () => {
    updateOfflineIndicator();
    stopFirestoreListeners();
    showToast("Offline Mode • Viewing saved data", "warning");
  });

  // Navigation handlers (Desktop & Mobile)
  document.querySelectorAll("[data-tab]").forEach(el => {
    el.addEventListener("click", () => {
      switchTab(el.dataset.tab);
    });
  });

  // Top-right Header Profile Pill shortcut
  const userHeaderPill = document.getElementById("user-header-pill");
  if (userHeaderPill) {
    userHeaderPill.addEventListener("click", () => switchTab("profile"));
    userHeaderPill.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        switchTab("profile");
      }
    });
  }

  // Profile Admin Panel trigger
  const profileAdminCard = document.getElementById("profile-admin-card");
  const btnProfileOpenAdmin = document.getElementById("btn-profile-open-admin");
  if (profileAdminCard) {
    profileAdminCard.addEventListener("click", () => switchTab("admin"));
  }
  if (btnProfileOpenAdmin) {
    btnProfileOpenAdmin.addEventListener("click", (e) => {
      e.stopPropagation();
      switchTab("admin");
    });
  }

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

  // Department Battle legend pills, focus badge, clickable cards & crosshair scrub (#tab-stats)
  const deptLegendPills = document.getElementById("dept-legend-pills");
  if (deptLegendPills) {
    deptLegendPills.addEventListener("click", (e) => {
      const pill = e.target.closest("[data-legend-dept]");
      if (!pill || !pill.dataset.legendDept) return;
      const chosen = pill.dataset.legendDept;
      AppState.highlightedStatsDept = (chosen === "ALL" || AppState.highlightedStatsDept === chosen) ? null : chosen;
      renderStats();
    });
  }

  document.getElementById("dept-prog-focus-badge")?.addEventListener("click", () => {
    AppState.highlightedStatsDept = null;
    renderStats();
  });

  document.getElementById("dept-battle-cards")?.addEventListener("click", (e) => {
    const card = e.target.closest("[data-card-dept]");
    if (!card || !card.dataset.cardDept) return;
    const chosen = card.dataset.cardDept;
    AppState.highlightedStatsDept = AppState.highlightedStatsDept === chosen ? null : chosen;
    renderStats();
  });

  const deptChartStage = document.getElementById("dept-chart-stage");
  if (deptChartStage) {
    deptChartStage.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".dept-progression-svg")) {
        handleDeptChartScrub(e.clientX);
      }
    });
    deptChartStage.addEventListener("pointermove", (e) => {
      if (e.pointerType === "mouse" || e.buttons > 0) {
        if (e.target.closest(".dept-progression-svg")) {
          handleDeptChartScrub(e.clientX);
        }
      }
    });
    deptChartStage.addEventListener("pointerleave", () => {
      hideDeptChartTooltip();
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

  // Hero PLAYERS 3D Card -> Smooth scroll to Player Rankings
  const playersStatCard = document.getElementById("playersStatCard");
  if (playersStatCard) {
    playersStatCard.addEventListener("click", () => {
      const rankingsSection = document.getElementById("playerRankingsSection");
      const leaderboardList = document.getElementById("leaderboard-container");
      if (rankingsSection) {
        rankingsSection.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      if (leaderboardList) {
        leaderboardList.classList.remove("rankings-highlight");
        void leaderboardList.offsetWidth; // Restart CSS animation cleanly
        leaderboardList.classList.add("rankings-highlight");
        setTimeout(() => {
          leaderboardList.classList.remove("rankings-highlight");
        }, 1200);
      }
    });
  }

  // Header & Modal Google Sign-In Triggers
  document.getElementById("btn-open-login")?.addEventListener("click", signInWithGoogle);
  document.getElementById("btn-google-signin-modal")?.addEventListener("click", signInWithGoogle);
  document.getElementById("btn-close-login")?.addEventListener("click", () => closeModal("modal-login"));
  document.getElementById("btn-back-onboarding")?.addEventListener("click", cancelOnboardingAndSignOut);

  // Real-Time Student ID Auto-Formatting (XXX-XXX-XXX)
  const onboardIdInput = document.getElementById("onboard-student-id");
  if (onboardIdInput) {
    onboardIdInput.addEventListener("input", () => {
      const formatted = formatStudentId(onboardIdInput.value);
      if (onboardIdInput.value !== formatted) {
        onboardIdInput.value = formatted;
      }
    });
  }

  // Onboarding Form Submit
  document.getElementById("onboarding-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!pendingOnboardingData) return;

    const name = document.getElementById("onboard-name").value.trim();
    const rawStudentId = document.getElementById("onboard-student-id").value;
    const studentId = formatStudentId(rawStudentId);
    if (onboardIdInput) onboardIdInput.value = studentId;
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

  // Admin Panel Filter, Demo Sandbox & Season Reset
  document.getElementById("admin-player-search")?.addEventListener("input", renderAdminPanel);
  document.getElementById("btn-admin-seed-demo")?.addEventListener("click", adminSeedDemoData);
  document.getElementById("btn-admin-delete-demo")?.addEventListener("click", adminDeleteDemoData);
  document.getElementById("btn-admin-reset-season")?.addEventListener("click", adminResetSeasonPoints);

  // Public Player Profile & Expanded Rating Analytics Modals
  document.getElementById("btn-close-public-profile")?.addEventListener("click", () => closeModal("modal-public-profile"));
  document.getElementById("modal-public-profile")?.addEventListener("click", (e) => {
    if (e.target.id === "modal-public-profile") closeModal("modal-public-profile");
  });

  document.getElementById("btn-close-rating-analytics")?.addEventListener("click", () => closeModal("modal-rating-analytics"));
  document.getElementById("modal-rating-analytics")?.addEventListener("click", (e) => {
    if (e.target.id === "modal-rating-analytics") closeModal("modal-rating-analytics");
  });

  document.getElementById("ra-filter-pills")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ra-filter]");
    if (!btn) return;
    activeAnalyticsFilter = btn.dataset.raFilter;
    document.querySelectorAll("#ra-filter-pills .ra-filter-pill").forEach(p => {
      p.classList.toggle("active", p === btn);
    });
    renderRatingAnalyticsModal();
  });

  document.getElementById("ra-chart-stage")?.addEventListener("click", (e) => {
    const node = e.target.closest(".ra-node-circle");
    if (node) {
      e.stopPropagation();
      showRatingAnalyticsTooltip(node);
    } else {
      hideRatingAnalyticsTooltip();
    }
  });

  // Initial render & 1s Rejection Grace Period Timer
  renderApp();
  startRejectionTimer();

  // Initialize PWA Service Worker, Smart Install UI, Header Refresh, and Splash Screen
  initSplashOverlay();
  registerServiceWorker();
  initPWAInstallHandlers();
  initHeaderRefresh();
});

function initSplashOverlay() {
  const splash = document.getElementById("cub-splash");
  if (!splash) return;

  setTimeout(() => {
    splash.classList.add("is-hidden");
  }, 650);

  setTimeout(() => {
    splash.style.display = "none";
  }, 1000);
}

/* ===================================================================
   PWA Service Worker, Smart Install Prompt & Custom Pull-to-Refresh
   =================================================================== */

let deferredInstallPrompt = null;
let installBannerDismissed = false;

function isAppStandalone() {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true
  );
}

function isMobileBrowserViewport() {
  return (
    window.innerWidth <= 768 ||
    /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "")
  );
}

function updateInstallUI() {
  const banner = document.getElementById("pwa-install-banner");
  const profileBtn = document.getElementById("btn-profile-install");
  const standalone = isAppStandalone();
  const canPrompt = Boolean(deferredInstallPrompt) && !standalone;

  if (profileBtn) {
    profileBtn.classList.toggle("hidden", !canPrompt);
  }

  if (banner) {
    const showBanner = canPrompt && isMobileBrowserViewport() && !installBannerDismissed;
    banner.classList.toggle("hidden", !showBanner);
  }
}

async function promptInstallPWA() {
  if (!deferredInstallPrompt) return;
  try {
    deferredInstallPrompt.prompt();
    const choiceResult = await deferredInstallPrompt.userChoice;
    if (choiceResult?.outcome === "accepted") {
      deferredInstallPrompt = null;
    }
  } catch (err) {
    console.warn("PWA install prompt error:", err);
  } finally {
    updateInstallUI();
  }
}

function initPWAInstallHandlers() {
  updateInstallUI();

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    installBannerDismissed = false;
    updateInstallUI();
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    installBannerDismissed = true;
    updateInstallUI();
    showToast("CUB 8-Ball installed! Launch anytime from your home screen.", "success");
  });

  const standaloneMedia = window.matchMedia("(display-mode: standalone)");
  if (standaloneMedia?.addEventListener) {
    standaloneMedia.addEventListener("change", updateInstallUI);
  }

  document.getElementById("btn-banner-install")?.addEventListener("click", promptInstallPWA);
  document.getElementById("btn-profile-install")?.addEventListener("click", promptInstallPWA);

  // Dismiss bottom install banner when user taps/clicks anywhere outside it
  document.addEventListener("click", (e) => {
    const banner = document.getElementById("pwa-install-banner");
    if (!banner || banner.classList.contains("hidden")) return;
    if (!e.target.closest("#pwa-install-banner")) {
      installBannerDismissed = true;
      banner.classList.add("hidden");
    }
  });
}

function registerServiceWorker() {
  if ("serviceWorker" in navigator) {
    const doRegister = () => {
      navigator.serviceWorker
        .register("./sw.js")
        .catch((err) => console.warn("Service Worker registration failed:", err));
    };
    if (document.readyState === "complete") {
      doRegister();
    } else {
      window.addEventListener("load", doRegister);
    }
  }
}

function initHeaderRefresh() {
  const btn = document.getElementById("btn-header-refresh");
  if (!btn) return;

  btn.addEventListener("click", () => {
    if (btn.classList.contains("is-spinning")) return;
    btn.classList.add("is-spinning");
    btn.disabled = true;
    clearLocalSyncCache();
    setTimeout(() => {
      window.location.reload();
    }, 280);
  });
}

// Attach handlers to window for inline HTML onclick attributes inside ES Module
window.openLoginModal = openLoginModal;
window.signInWithGoogle = signInWithGoogle;
window.loginWithGoogle = signInWithGoogle;
window.saveStudentProfile = saveStudentProfile;
window.submitMatch = submitMatch;
window.approveMatch = approveMatch;
window.rejectMatch = rejectMatch;
window.undoRejectMatch = undoRejectMatch;
window.logoutUser = logoutUser;
window.switchTab = switchTab;
window.openPublicPlayerProfile = openPublicPlayerProfile;
window.openRatingAnalytics = openRatingAnalytics;
window.adminForceApprove = adminForceApprove;
window.adminDeleteMatch = adminDeleteMatch;
window.adminDeleteMatchAndRevert = adminDeleteMatchAndRevert;
window.adminQuickDeleteFeedMatch = adminQuickDeleteFeedMatch;
window.adminAdjustPoints = adminAdjustPoints;
window.adminSetCustomPoints = adminSetCustomPoints;
window.adminToggleBanPlayer = adminToggleBanPlayer;
window.adminResetPlayerStats = adminResetPlayerStats;
window.adminToggleStudentAdmin = adminToggleStudentAdmin;
window.adminRemovePlayer = adminToggleBanPlayer;
window.adminDeleteDemoPlayer = adminDeleteDemoPlayer;
window.adminResetSeasonPoints = adminResetSeasonPoints;

window.cub8Ball = {
  signInWithGoogle,
  saveStudentProfile,
  submitMatch,
  approveMatch,
  rejectMatch,
  undoRejectMatch,
  logoutUser,
  switchTab,
  openLoginModal,
  adminForceApprove,
  adminDeleteMatch,
  adminDeleteMatchAndRevert,
  adminQuickDeleteFeedMatch,
  adminAdjustPoints,
  adminSetCustomPoints,
  adminToggleBanPlayer,
  adminResetPlayerStats,
  adminToggleStudentAdmin,
  adminResetSeasonPoints
};
