const express = require("express");
const cors = require("cors");
const Database = require("better-sqlite3");

const app = express();
app.use(cors());
app.use(express.json());

const db = new Database("db.sqlite");

// === TABLES ===
db.prepare(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT UNIQUE,
  username TEXT,
  created_at INTEGER
)
`).run();

db.prepare(`
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room TEXT,
  user_id TEXT,
  username TEXT,
  message TEXT,
  created_at INTEGER
)
`).run();

// ============== USER APIs ==============

// register / update user
app.post("/register", (req, res) => {
  const { user_id, username } = req.body;
  if (!user_id || !username) {
    return res.status(400).json({ error: "user_id & username required" });
  }

  const now = Date.now();

  // upsert manual biar aman di semua versi sqlite
  const existing = db
    .prepare("SELECT id FROM users WHERE user_id = ?")
    .get(user_id);

  if (existing) {
    db.prepare("UPDATE users SET username = ? WHERE user_id = ?").run(
      username,
      user_id
    );
  } else {
    db.prepare(
      "INSERT INTO users (user_id, username, created_at) VALUES (?, ?, ?)"
    ).run(user_id, username, now);
  }

  res.json({ status: "ok" });
});

// cek username ada / tidak
app.get("/user-exists", (req, res) => {
  const username = req.query.username;
  if (!username) return res.json({ exists: false });

  const row = db
    .prepare(
      "SELECT user_id, username FROM users WHERE lower(username) = lower(?) LIMIT 1"
    )
    .get(username);

  if (!row) return res.json({ exists: false });

  res.json({ exists: true, user_id: row.user_id, username: row.username });
});

// ambil username dari user_id
app.get("/user-by-id", (req, res) => {
  const user_id = req.query.user_id;
  if (!user_id) return res.json({ found: false });

  const row = db
    .prepare("SELECT user_id, username FROM users WHERE user_id = ?")
    .get(user_id);

  if (!row) return res.json({ found: false });
  res.json({ found: true, user_id: row.user_id, username: row.username });
});

// list DM rooms untuk history
app.get("/dm-rooms", (req, res) => {
  const user_id = req.query.user_id;
  if (!user_id) return res.json([]);

  const rows = db
    .prepare(
      `
      SELECT room, MAX(created_at) as last_time
      FROM messages
      WHERE room != 'global' AND user_id = ?
      GROUP BY room
      ORDER BY last_time DESC
    `
    )
    .all(user_id);

  const result = rows.map((r) => {
    const parts = r.room.split("_");
    const other_id = parts[0] === user_id ? parts[1] : parts[0];
    const u = db
      .prepare("SELECT username FROM users WHERE user_id = ?")
      .get(other_id);
    return {
      room: r.room,
      other_id,
      other_username: u ? u.username : "(unknown)",
      last_time: r.last_time,
    };
  });

  res.json(result);
});

// ============== CHAT APIs ==============

let clients = [];

// kirim pesan
// ---------------- SEND MESSAGE ----------------
app.post("/send", (req, res) => {
  const { room, user_id, username, message } = req.body;

  // validasi input
  if (!room || !user_id || !username || !message) {
    return res.status(400).json({ error: "Invalid data" });
  }

  const createdAt = Date.now();

  // 1. Register user jika belum ada
  db.prepare(`
    INSERT OR IGNORE INTO users (user_id, username, created_at)
    VALUES (?, ?, ?)
  `).run(user_id, username, createdAt);

  // 2. Update username jika berubah (biar history selalu sesuai)
  db.prepare(`
    UPDATE users SET username = ? WHERE user_id = ?
  `).run(username, user_id);

  // 3. Insert message
  db.prepare(`
    INSERT INTO messages (room, user_id, username, message, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(room, user_id, username, message, createdAt);

  // 4. Trigger pending long polling clients
  clients
    .filter(c => c.room === room && !c.responded)
    .forEach(c => {
      c.responded = true;
      c.res.json({ newMessage: true });
    });

  // 5. Bersihkan client yang sudah ditrigger
  clients = clients.filter(c => !c.responded);

  // 6. Balikkan status
  res.json({ status: "ok" });
});


// long polling
app.get("/poll", (req, res) => {
  const room = req.query.room;
  if (!room) return res.json({ newMessage: false });

  req.setTimeout(25000);

  // client object
  const client = {
    room,
    res,
    responded: false
  };

  clients.push(client);

  // timeout fallback
  setTimeout(() => {
    if (!client.responded) {
      client.responded = true;
      res.json({ newMessage: false });
    }

    // remove from list
    clients = clients.filter(c => c !== client);
  }, 24000);
});


// ambil pesan per room
app.get("/messages", (req, res) => {
  const room = req.query.room;
  if (!room) return res.json([]);

  const rows = db
    .prepare("SELECT * FROM messages WHERE room = ? ORDER BY id ASC")
    .all(room);

  res.json(rows);
});

// serve file html dari folder public
app.use(express.static("public"));

app.listen(3000, () =>
  console.log("Server running on http://localhost:3000/home.html")
);
