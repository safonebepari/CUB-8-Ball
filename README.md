# 🎱 CUB 8-Ball — Official Campus Pool Leaderboard

A permanent, mobile-first web application built for **Canadian University of Bangladesh (CUB)** students to track ranked 8-ball pool matches, verify game results fairly, and climb the all-time university leaderboard.

🔗 **Live Demo:** [https://safonebepari.github.io/CUB-8-Ball/](https://safonebepari.github.io/CUB-8-Ball/)

---

## ✨ Key Features

- **🏆 All-Time University Ladder:** Live rankings sorted by points (`1000` starting rating, `+20` pts per verified win), complete with a Top-3 Podium showcase and department quick-filters (`CSE`, `BBA`, `EEE`, `ENG`, `LLB`).
- **🛡️ Peer-to-Peer Anti-Cheat Verification:** Match results submitted by a player remain pending until confirmed by the opponent under their **Approvals** queue.
- **↩️ 20-Minute Undo Window:** Accidentally rejected a match? Players can reverse a rejection within 20 minutes from their **Recent Decisions** log.
- **📱 Mobile-First & Low-Bandwidth Optimized:** Designed specifically for one-handed smartphone use beside the pool table, featuring fast load times, automatic Google avatar fallbacks, and clean CUB Crimson (`#c8102e`) branding.
- **👤 Student Profiles & Match History:** Tracks each student's CUB ID, department, win rate, rank badge, and verified match history.

---

## 🛠️ Tech Stack

- **Frontend:** HTML5, CSS3 (Custom CUB Crimson Theme & Responsive Mobile Layout), Vanilla JavaScript (ES6+)
- **Backend & Auth *(Next Milestone)*:** Firebase Authentication (Google Sign-In) & Cloud Firestore (Real-Time Match Sync)
- **Hosting:** GitHub Pages

---

## 🚀 Running Locally

1. Clone the repository:
   ```bash
   git clone [https://github.com/safonebepari/CUB-8-Ball.git](https://github.com/safonebepari/CUB-8-Ball.git)
