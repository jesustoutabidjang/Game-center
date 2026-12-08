const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'server_state.json');
const FIREBASE_DB_URL = (process.env.FIREBASE_DB_URL || '').trim().replace(/\/$/, '');

app.use(cors());
app.use(express.json({ limit: '25mb' }));
app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

let sharedState = null;
let dbLoaded = false;

if (fs.existsSync(DATA_FILE)) {
  try { sharedState = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) {}
}

async function loadFromFirebaseIfConfigured() {
  if (!FIREBASE_DB_URL || dbLoaded) return;
  dbLoaded = true;
  try {
    const res = await fetch(`${FIREBASE_DB_URL}/duel_chronicle_state.json`);
    if (res.ok) {
      const data = await res.json();
      if (data && data.cards) {
        sharedState = sanitizeState(data);
        try { fs.writeFileSync(DATA_FILE, JSON.stringify(sharedState, null, 2)); } catch (e) {}
        console.log('Loaded persistent server state from Firebase Realtime DB.');
      }
    }
  } catch (e) {
    console.error('Firebase load warning:', e.message);
  }
}

function saveToFirebaseIfConfigured(stateObj) {
  if (!FIREBASE_DB_URL || !stateObj) return;
  fetch(`${FIREBASE_DB_URL}/duel_chronicle_state.json`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(stateObj)
  }).catch((e) => console.error('Firebase save warning:', e.message));
}


function sanitizeState(st) {
  if (!st || typeof st !== 'object') return st;
  if (!Array.isArray(st.cards)) st.cards = [];
  if (!Array.isArray(st.synergies)) st.synergies = [];
  if (!Array.isArray(st.bosses)) st.bosses = [];
  if (!Array.isArray(st.quests)) st.quests = [];
  if (!Array.isArray(st.marketListings)) st.marketListings = [];
  if (!st.players || typeof st.players !== 'object') st.players = {};
  if (!st.pvpRooms || typeof st.pvpRooms !== 'object') st.pvpRooms = {};
  for (const pid of Object.keys(st.players)) {
    const p = st.players[pid];
    if (p) {
      p.id = p.id || pid;
      p.coins = Number(p.coins || 0);
      if (!Array.isArray(p.inventory)) p.inventory = [];
      if (!Array.isArray(p.ownedCardIds)) p.ownedCardIds = [];
      if (!Array.isArray(p.deckUnits)) p.deckUnits = [];
      if (!Array.isArray(p.deckSpecials)) p.deckSpecials = [];
      if (!Array.isArray(p.claimedQuests)) p.claimedQuests = [];
      if (!Array.isArray(p.clearedBosses)) p.clearedBosses = [];
      if (!p.stats || typeof p.stats !== 'object') p.stats = {};
    }
  }
  return st;
}

function mergeServerState(current, incoming, actorId) {
  if (!current || !current.cards) return incoming;
  const merged = { ...current };

  const mergedPlayers = { ...(current.players || {}) };
  const incPlayers = incoming.players || {};
  for (const pid of Object.keys(incPlayers)) {
    const curP = mergedPlayers[pid];
    const incP = incPlayers[pid];
    if (!curP || pid === actorId || (incP.updatedAt || 0) >= (curP.updatedAt || 0)) {
      mergedPlayers[pid] = incP;
    }
  }
  merged.players = mergedPlayers;

  const curAdmTs = (current.meta && current.meta.adminUpdatedAt) || current.updatedAt || 0;
  const incAdmTs = (incoming.meta && incoming.meta.adminUpdatedAt) || incoming.updatedAt || 0;
  if (incAdmTs >= curAdmTs) {
    merged.adminPassword = incoming.adminPassword;
    merged.remoteServerUrl = incoming.remoteServerUrl;
    merged.settings = incoming.settings;
    merged.cards = incoming.cards;
    merged.synergies = incoming.synergies;
    merged.bosses = incoming.bosses;
    merged.quests = incoming.quests;
    if (incoming.aiDifficulties) merged.aiDifficulties = incoming.aiDifficulties;
    if (incoming.elementEffects) merged.elementEffects = incoming.elementEffects;
    if (incoming.vfxLibrary) merged.vfxLibrary = incoming.vfxLibrary;
  }

  const curMktTs = (current.meta && current.meta.marketUpdatedAt) || current.updatedAt || 0;
  const incMktTs = (incoming.meta && incoming.meta.marketUpdatedAt) || incoming.updatedAt || 0;
  if (incMktTs >= curMktTs) {
    merged.marketListings = incoming.marketListings || [];
  }

  const curPvpTs = (current.meta && current.meta.pvpUpdatedAt) || current.updatedAt || 0;
  const incPvpTs = (incoming.meta && incoming.meta.pvpUpdatedAt) || incoming.updatedAt || 0;
  if (incPvpTs >= curPvpTs) {
    merged.pvpRooms = incoming.pvpRooms || {};
  }

  merged.meta = {
    adminUpdatedAt: Math.max(curAdmTs, incAdmTs),
    marketUpdatedAt: Math.max(curMktTs, incMktTs),
    pvpUpdatedAt: Math.max(curPvpTs, incPvpTs)
  };
  merged.updatedAt = Date.now();
  return merged;
}

app.get('/api/state', async (req, res) => {
  await loadFromFirebaseIfConfigured();
  res.json({ ok: true, state: sanitizeState(sharedState), persistentDb: Boolean(FIREBASE_DB_URL) });
});

app.post('/api/state', async (req, res) => {
  await loadFromFirebaseIfConfigured();
  const payload = req.body && req.body.state ? req.body.state : req.body;
  const actorId = req.body && req.body.actorId ? req.body.actorId : null;
  if (payload && payload.cards) {
    sharedState = mergeServerState(sharedState, payload, actorId);
    try { fs.writeFileSync(DATA_FILE, JSON.stringify(sharedState, null, 2)); } catch (e) {}
    saveToFirebaseIfConfigured(sharedState);
  }
  res.json({ ok: true, updatedAt: sharedState ? sharedState.updatedAt : Date.now(), state: sharedState });
});

app.listen(PORT, async () => {
  await loadFromFirebaseIfConfigured();
  console.log(`DUEL CHRONICLE ONLINE v4.7 server running on port ${PORT} (Persistent DB: ${Boolean(FIREBASE_DB_URL)})`);
});
