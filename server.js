const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const bodyParser = require('body-parser');
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const app = express();
const PORT = process.env.PORT || 3000;

// ── Timezone helper (IST = UTC+5:30) ──────────────────────────────────────────
function getIST() {
  const now = new Date();
  const istOffset = 5.5 * 60 * 60 * 1000; // 5h 30m in ms
  const ist = new Date(now.getTime() + istOffset);
  return ist;
}

function formatTime(dateObj) {
  let h = dateObj.getUTCHours();
  const m = String(dateObj.getUTCMinutes()).padStart(2, '0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${String(h).padStart(2, '0')}:${m} ${ampm}`;
}

function formatDate(dateObj) {
  const d = String(dateObj.getUTCDate()).padStart(2, '0');
  const mo = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
  const y = dateObj.getUTCFullYear();
  return `${d}-${mo}-${y}`;
}

// ── File paths ─────────────────────────────────────────────────────────────────
const DATA_DIR  = path.join(__dirname, 'data');
const DB_FILE   = path.join(DATA_DIR, 'db.json');
const LCD_FILE  = path.join(DATA_DIR, 'lcd.txt');

// Ensure data directory & files exist
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(DB_FILE))  fs.writeFileSync(DB_FILE, JSON.stringify({ users: [], sensors: [] }, null, 2));
if (!fs.existsSync(LCD_FILE)) fs.writeFileSync(LCD_FILE, 'Hello SISTec!');

// ── DB helpers ─────────────────────────────────────────────────────────────────
function readDB() {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch {
    return { users: [], sensors: [] };
  }
}

function writeDB(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

// ── Middleware ─────────────────────────────────────────────────────────────────
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(session({
  secret: process.env.SESSION_SECRET || 'sistec-iot-secret-2026',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 24 * 60 * 60 * 1000 } // 1 day
}));

// Auth middleware
function requireAuth(req, res, next) {
  if (req.session && req.session.user) return next();
  res.redirect('/index.html');
}

// ── Page Routes ────────────────────────────────────────────────────────────────
app.get('/', (req, res) => {
  if (req.session && req.session.user) return res.redirect('/dashboard.html');
  res.redirect('/index.html');
});

// ── Auth API ───────────────────────────────────────────────────────────────────
// Register
app.post('/api/auth/register', async (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password)
      return res.json({ success: false, message: 'All fields are required' });

    const db = readDB();
    const exists = db.users.find(u => u.email === email.toLowerCase());
    if (exists)
      return res.json({ success: false, message: 'Email already registered' });

    const hashed = await bcrypt.hash(password, 10);
    const user = { id: uuidv4(), name, email: email.toLowerCase(), password: hashed, createdAt: new Date().toISOString() };
    db.users.push(user);
    writeDB(db);

    req.session.user = { id: user.id, name: user.name, email: user.email };
    res.json({ success: true, message: 'Registered successfully' });
  } catch (err) {
    res.json({ success: false, message: 'Server error' });
  }
});

// Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password)
      return res.json({ success: false, message: 'All fields are required' });

    const db = readDB();
    const user = db.users.find(u => u.email === email.toLowerCase());
    if (!user)
      return res.json({ success: false, message: 'Invalid email or password' });

    const match = await bcrypt.compare(password, user.password);
    if (!match)
      return res.json({ success: false, message: 'Invalid email or password' });

    req.session.user = { id: user.id, name: user.name, email: user.email };
    res.json({ success: true, message: 'Login successful' });
  } catch (err) {
    res.json({ success: false, message: 'Server error' });
  }
});

// Logout
app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => res.json({ success: true }));
});

// Get current user info
app.get('/api/auth/me', (req, res) => {
  if (req.session && req.session.user)
    return res.json({ success: true, user: req.session.user });
  res.json({ success: false });
});

// ── Sensor API ─────────────────────────────────────────────────────────────────
// API 1: Save sensor data (called by ESP8266 — supports both HTTP & HTTPS)
// GET  /api/sensor?temp=25&humidity=60
// POST /api/sensor  { temp, humidity }
app.get('/api/sensor', (req, res) => {
  const { temp, humidity } = req.query;
  saveSensor(temp, humidity, res);
});

app.post('/api/sensor', (req, res) => {
  const { temp, humidity } = req.body;
  saveSensor(temp, humidity, res);
});

function saveSensor(temp, humidity, res) {
  if (temp === undefined || humidity === undefined)
    return res.json({ success: false, message: 'temp and humidity required' });

  const t = parseFloat(temp);
  const h = parseFloat(humidity);
  if (isNaN(t) || isNaN(h))
    return res.json({ success: false, message: 'Invalid values' });

  const istNow = getIST();
  const record = {
    id: uuidv4(),
    temperature: t,
    humidity: h,
    time: formatTime(istNow),
    date: formatDate(istNow),
    timestamp: istNow.toISOString()
  };

  const db = readDB();
  db.sensors.push(record);
  // Keep max 500 records
  if (db.sensors.length > 500) db.sensors = db.sensors.slice(-500);
  writeDB(db);

  res.json({ success: true, message: 'Data saved', data: record });
}

// Get all sensor records
app.get('/api/sensor/all', requireAuth, (req, res) => {
  const db = readDB();
  const records = [...db.sensors].reverse(); // latest first
  res.json({ success: true, data: records });
});

// Get latest sensor record
app.get('/api/sensor/latest', requireAuth, (req, res) => {
  const db = readDB();
  if (!db.sensors.length) return res.json({ success: true, data: null });
  const latest = db.sensors[db.sensors.length - 1];
  res.json({ success: true, data: latest });
});

// Delete sensor record
app.delete('/api/sensor/:id', requireAuth, (req, res) => {
  const db = readDB();
  const before = db.sensors.length;
  db.sensors = db.sensors.filter(s => s.id !== req.params.id);
  if (db.sensors.length === before)
    return res.json({ success: false, message: 'Record not found' });
  writeDB(db);
  res.json({ success: true, message: 'Deleted' });
});

// ── LCD API ────────────────────────────────────────────────────────────────────
// Save LCD text (from dashboard)
app.post('/api/lcd', requireAuth, (req, res) => {
  const { text } = req.body;
  if (!text) return res.json({ success: false, message: 'Text required' });
  const safe = String(text).slice(0, 16); // max 16 chars
  fs.writeFileSync(LCD_FILE, safe);
  res.json({ success: true, message: 'LCD text saved', text: safe });
});

// API 2: Fetch LCD text (called by ESP8266)
app.get('/api/lcd', (req, res) => {
  try {
    const text = fs.readFileSync(LCD_FILE, 'utf8').trim();
    res.json({ success: true, text });
  } catch {
    res.json({ success: true, text: 'SISTec IoT 2026' });
  }
});

// ── Start Server ───────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`✅ SISTec IoT Server running on port ${PORT}`);
  console.log(`📡 Sensor API: http://localhost:${PORT}/api/sensor?temp=25&humidity=60`);
  console.log(`🖥️  LCD API:   http://localhost:${PORT}/api/lcd`);
});