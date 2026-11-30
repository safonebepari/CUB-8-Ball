# 🎱 CUB 8-Ball — Official Campus Pool Leaderboard

A permanent, mobile-first web application built for **Canadian University of Bangladesh (CUB)** students to track ranked 8-ball pool matches, verify game results fairly, and climb the all-time university leaderboard.

Built with **pure HTML5, Vanilla CSS3, and Vanilla JavaScript** (strictly zero build tools or complex bundlers, ready to deploy directly to **GitHub Pages**).

🔗 **Live Demo:** [https://safonebepari.github.io/CUB-8-Ball/](https://safonebepari.github.io/CUB-8-Ball/)

---

## ✨ Key Features

- **🏆 All-Time University Ladder:** Live rankings sorted by points (`1000` starting rating, `+20` pts per verified win), complete with a Top-3 Podium showcase and department quick-filters (`CSE`, `BBA`, `EEE`, `ENG`, `LLB`).
- **🛡️ Peer-to-Peer Anti-Cheat Verification:** Match results submitted by a player remain pending until confirmed by the opponent under their **Approvals** queue.
- **↩️ 20-Minute Undo Window:** Accidentally rejected a match? Players can reverse a rejection within 20 minutes from their **Recent Decisions** log.
- **📱 Mobile-First & Low-Bandwidth Optimized:** Designed specifically for one-handed smartphone use beside the pool table, featuring fast load times, automatic Google avatar fallbacks (`photoURL`), and clean CUB Crimson (`#c8102e`) branding.
- **👤 Student Profiles & Match History:** Tracks each student's locked CUB ID, department, win rate, rank badge, and verified match history.

---

## 🛠️ Tech Stack

- **Frontend:** HTML5, CSS3 (Custom CUB Crimson Theme & Responsive Mobile Layout), Vanilla JavaScript (ES6+)
- **Backend & Auth *(Next Milestone)*:** Firebase Authentication (Google Sign-In) & Cloud Firestore (Real-Time Match Sync)
- **Hosting:** GitHub Pages

---

## 📁 File Structure

```
Uniproject/
├── index.html        # Semantic HTML5 markup, responsive layouts, modals, CUB Half-Maple Leaf crest
├── style.css         # Modern CUB Crimson design system, mobile-first responsive styling
├── app.js            # State management, LocalStorage persistence, modular logic & undo timer
├── .nojekyll         # Disables Jekyll processing for GitHub Pages static serving
└── README.md         # Documentation & Firebase migration guide
```

---

## 🚀 Running Locally

Because this project uses pure HTML, CSS, and JavaScript, no `npm install` or compilation step is required!

### Option 1: Double Click
Simply open [index.html](file:///home/safone/Documents/Uniproject/index.html) in any modern browser (Chrome, Firefox, Safari, Edge).

### Option 2: Local HTTP Server (Python)
```bash
python3 -m http.server 3000
```
Then visit `http://localhost:3000` in your browser.

---

## 🌐 Hosting on GitHub Pages

1. In GitHub, go to your repository settings: **Settings** > **Pages**.
2. Under **Build and deployment** > **Branch**, select `main` and root `/`, then click **Save**.
3. Your app will be live at `https://safonebepari.github.io/CUB-8-Ball/`!

---

## 🔌 Firebase Integration Guide

All database operations in [app.js](file:///home/safone/Documents/Uniproject/app.js) are cleanly separated and marked with explicit `// TODO: Replace with Firebase` comments:

### 1. Firebase Authentication (`loginWithGoogle`)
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
import { collection, addDoc, runTransaction, doc, increment } from "firebase/firestore";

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
