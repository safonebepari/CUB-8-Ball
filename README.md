# 🎱 CUB 8-Ball - University 8-Ball Pool Ranking System

A modern, responsive, mobile-first web application built with **pure HTML, Vanilla CSS, and Vanilla JavaScript** (strictly zero frameworks or build tools, ready to deploy directly to **GitHub Pages**).

Designed specifically for the Canadian University of Bangladesh (CUB) pool community.

---

## ✨ Features

### 1. 📱 Mobile-First & PC-Friendly UI/UX
- **Ergonomic Mobile Layout**: Designed for one-handed smartphone use with a fixed **Bottom Navigation Bar** (Leaderboard, Submit Match, Approvals with notification badge, Profile) and large, thumb-friendly touch targets.
- **Polished Desktop Experience**: Automatically centers inside a sleek `max-width: 850px` container with a top header navigation bar on PC/tablet displays.
- **Billiard Table Theme**: High-contrast Dark Mode with billiard emerald green (`#10b981`), trophy gold (`#f59e0b`), metallic podium badges (Gold 🥇, Silver 🥈, Bronze 🥉), and smooth card micro-animations.

### 2. 🔐 Authentication & Student ID Onboarding
- **Google Sign-In Modal**: Simulate authenticating with university Google accounts.
- **Quick Player Switcher**: Seamlessly switch between test players (`Tanvir Ahmed`, `Mahir Faisal`, `Samira Rahman`, etc.) directly from the header to test opponent verification workflows without reloading.
- **First-Time Student Onboarding**: Onboarding modal captures Full Name, Unique Student ID (e.g. `261-115-001`), and Department/Batch. Once submitted, **the Student ID is permanently locked** for anti-cheat fair-play tracking.

### 3. 🏆 Live Leaderboard & Recent Matches Feed
- **Top 3 Visual Podium**: Highlights the top 3 university pool masters with gold crowns and custom avatar rings.
- **Live Search Filter**: Instant, real-time search filtering by Student Name or Student ID.
- **Detailed Match Records**: Tracks total points (default 1000), matches played, wins, losses, and win rate %.
- **Recent Matches Live Feed**: Displays recently verified campus matches with timestamps and point deltas.

### 4. 🛡️ Anti-Cheat Match Verification System
- **Submit Match**: Select opponents from a searchable dropdown, select outcome (*I Won* or *Opponent Won*), and add optional table notes.
- **Pending Approvals**: Matches do **not** award points immediately. Instead, they appear in the opponent's **Approvals** tab with a **red notification badge**.
- **Approve or Dispute**: Opponents can click **Approve** (+20 points for winner, -15 points for loser) or **Dispute / Reject**.
- **Point Economy**: Automatic point updates upon mutual confirmation.

### 5. 👤 Player Profile & Personal History
- Full breakdown of personal statistics, win rate progress bar, locked Student ID badge, and historical match logs.

---

## 📁 File Structure

```
Uniproject/
├── index.html        # Semantic HTML5 markup, responsive layouts, modals
├── style.css         # Modern CSS design system, dark mode, emerald/gold theme
├── app.js            # State management, LocalStorage persistence, modular logic
└── README.md         # Documentation & Firebase migration guide
```

---

## 🚀 How to Run Locally

Because this project uses pure HTML, CSS, and JavaScript, no `npm install` or compilation step is required!

### Option 1: Double Click
Simply open [index.html](file:///home/safone/Documents/Uniproject/index.html) in any modern browser (Chrome, Firefox, Safari, Edge).

### Option 2: Local HTTP Server (Python)
```bash
python3 -m http.server 3000
```
Then visit `http://localhost:3000` in your browser.

---

## 🌐 How to Host on GitHub Pages (Zero Config)

1. Create a new GitHub repository (e.g., `cub-8ball`).
2. Push `index.html`, `style.css`, and `app.js` to the `main` branch:
   ```bash
   git init
   git add .
   git commit -m "Initial commit of CUB 8-Ball app"
   git branch -M main
   git remote add origin https://github.com/<your-username>/cub-8ball.git
   git push -u origin main
   ```
3. In GitHub, go to **Settings** > **Pages**.
4. Under **Branch**, select `main` and root `/`, then click **Save**.
5. Your app is now live at `https://<your-username>.github.io/cub-8ball/`!

---

## 🔌 Firebase Integration Guide

All database operations in [app.js](file:///home/safone/Documents/Uniproject/app.js) are cleanly separated and marked with explicit `// TODO: Replace with Firebase` comments:

### 1. Firebase Authentication (`loginWithGoogle`)
Replace the mock selector in [app.js](file:///home/safone/Documents/Uniproject/app.js) with Firebase Auth:
```javascript
import { getAuth, signInWithPopup, GoogleAuthProvider } from "firebase/auth";

const auth = getAuth();
const provider = new GoogleAuthProvider();

async function loginWithGoogle() {
  const result = await signInWithPopup(auth, provider);
  const user = result.user;
  // Check if user document exists in Firestore 'players' collection
}
```

### 2. Player Profile Storage (`saveStudentProfile`)
Save player metadata to the `players` collection in Firestore:
```javascript
import { getFirestore, doc, setDoc } from "firebase/firestore";

const db = getFirestore();
await setDoc(doc(db, "players", user.uid), {
  name: profileData.name,
  studentId: profileData.studentId,
  department: profileData.department,
  points: 1000,
  wins: 0,
  losses: 0,
  profileLocked: true
});
```

### 3. Match Submission & Approval (`submitMatch`, `approveMatch`)
Store match records in a `matches` collection:
```javascript
import { collection, addDoc, runTransaction, doc } from "firebase/firestore";

// Submit match
await addDoc(collection(db, "matches"), {
  submitterUid,
  opponentUid,
  claimedWinnerUid,
  status: "PENDING",
  createdAt: new Date().toISOString()
});

// Approve match with atomic transaction
await runTransaction(db, async (transaction) => {
  const matchRef = doc(db, "matches", matchId);
  const winnerRef = doc(db, "players", winnerUid);
  const loserRef = doc(db, "players", loserUid);

  transaction.update(matchRef, { status: "APPROVED", approvedAt: new Date().toISOString() });
  transaction.update(winnerRef, { points: increment(20), wins: increment(1) });
  transaction.update(loserRef, { points: increment(-15), losses: increment(1) });
});
```
