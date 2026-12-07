const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'server_state.json');

app.use(cors());
app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'public')));

let sharedState = null;
if (fs.existsSync(DATA_FILE)) {
  try { sharedState = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) {}
}

app.get('/api/state', (req, res) => {
  res.json({ ok: true, state: sharedState });
});

app.post('/api/state', (req, res) => {
  if (req.body && req.body.cards) {
    sharedState = req.body;
    fs.writeFileSync(DATA_FILE, JSON.stringify(sharedState, null, 2));
  }
  res.json({ ok: true, updatedAt: Date.now() });
});

app.listen(PORT, () => {
  console.log(`DUEL CHRONICLE ONLINE server running on http://localhost:${PORT}`);
});
