const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'server_state.json');
const FIREBASE_DB_URL = (process.env.FIREBASE_DB_URL || '').trim().replace(/\/$/, '');

app.use(cors());
app.use(express.json({ limit: '15mb' }));
app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

let sharedState = null;
let cachedGetResponse = null;
let dbLoaded = false;

if (fs.existsSync(DATA_FILE)) {
  try { sharedState = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) {}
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

  // Prune excess old/finished PvP rooms to keep memory tiny
  const roomIds = Object.keys(st.pvpRooms);
  if (roomIds.length > 8) {
    for (const rid of roomIds.slice(0, roomIds.length - 8)) {
      delete st.pvpRooms[rid];
    }
  }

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

function rebuildGetCache() {
  cachedGetResponse = JSON.stringify({
    ok: true,
    state: sharedState,
    persistentDb: Boolean(FIREBASE_DB_URL)
  });
}

async function loadFromFirebaseIfConfigured() {
  if (!FIREBASE_DB_URL || dbLoaded) return;
  try {
    const res = await fetch(`${FIREBASE_DB_URL}/duel_chronicle_state.json`);
    if (res.ok) {
      const data = await res.json();
      dbLoaded = true;
      if (data && Array.isArray(data.cards) && data.cards.length > 0) {
        sharedState = sanitizeState(data);
        rebuildGetCache();
        try { fs.writeFileSync(DATA_FILE, JSON.stringify(sharedState)); } catch (e) {}
        console.log('Loaded persistent server state from Firebase Realtime DB.');
      }
    }
  } catch (e) {
    console.error('Firebase load warning:', e.message);
  }
}

async function saveToFirebaseIfConfigured(compactJson) {
  if (!FIREBASE_DB_URL || !compactJson) return;
  try {
    const res = await fetch(`${FIREBASE_DB_URL}/duel_chronicle_state.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: compactJson
    });
    if (!res.ok) console.error('Firebase PUT failed:', res.status);
  } catch (e) {
    console.error('Firebase save warning:', e.message);
  }
}

app.get('/api/state', async (req, res) => {
  await loadFromFirebaseIfConfigured();
  const since = Number(req.query.since || 0);
  if (since > 0 && sharedState && Number(sharedState.updatedAt || 0) <= since) {
    res.json({ ok: true, unchanged: true, persistentDb: Boolean(FIREBASE_DB_URL) });
    return;
  }
  if (!cachedGetResponse) rebuildGetCache();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.send(cachedGetResponse);
});

app.post('/api/state', async (req, res) => {
  await loadFromFirebaseIfConfigured();
  const body = req.body || {};
  const scope = body.scope || 'player';
  const actorId = body.actorId || null;

  if (scope === 'restore' && body.state && body.state.cards) {
    sharedState = sanitizeState(body.state);
  } else if (scope === 'seed' && (!sharedState || !sharedState.cards || sharedState.cards.length === 0) && body.state) {
    sharedState = sanitizeState(body.state);
  } else if (sharedState && sharedState.cards) {
    sharedState = sanitizeState(sharedState);
    if (scope === 'admin' && body.adminData) {
      const a = body.adminData;
      if (a.adminPassword !== undefined) sharedState.adminPassword = a.adminPassword;
      if (a.remoteServerUrl !== undefined) sharedState.remoteServerUrl = a.remoteServerUrl;
      if (a.settings) sharedState.settings = a.settings;
      if (Array.isArray(a.cards)) sharedState.cards = a.cards;
      if (Array.isArray(a.synergies)) sharedState.synergies = a.synergies;
      if (Array.isArray(a.bosses)) sharedState.bosses = a.bosses;
      if (Array.isArray(a.quests)) sharedState.quests = a.quests;
      if (Array.isArray(a.aiDifficulties)) sharedState.aiDifficulties = a.aiDifficulties;
      if (a.elementEffects) sharedState.elementEffects = a.elementEffects;
      if (Array.isArray(a.vfxLibrary)) sharedState.vfxLibrary = a.vfxLibrary;
      if (a.players && typeof a.players === 'object') {
        for (const pid of Object.keys(a.players)) {
          sharedState.players[pid] = a.players[pid];
        }
      }
    } else if (scope === 'market') {
      if (Array.isArray(body.marketListings)) sharedState.marketListings = body.marketListings;
      if (body.players && typeof body.players === 'object') {
        for (const pid of Object.keys(body.players)) {
          sharedState.players[pid] = body.players[pid];
        }
      }
    } else if (scope === 'pvp') {
      if (body.pvpRooms && typeof body.pvpRooms === 'object') sharedState.pvpRooms = body.pvpRooms;
      if (actorId && body.player) sharedState.players[actorId] = body.player;
    } else if (actorId && body.player) {
      sharedState.players[actorId] = body.player;
    }
  } else if (body.state && body.state.cards) {
    sharedState = sanitizeState(body.state);
  }

  if (sharedState) {
    sharedState.updatedAt = Date.now();
    sharedState = sanitizeState(sharedState);
    const compactJson = JSON.stringify(sharedState);
    rebuildGetCache();
    try { fs.writeFileSync(DATA_FILE, compactJson); } catch (e) {}
    await saveToFirebaseIfConfigured(compactJson);
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.send(cachedGetResponse || JSON.stringify({ ok: true, state: sharedState }));
});

app.listen(PORT, async () => {
  await loadFromFirebaseIfConfigured();
  if (sharedState) rebuildGetCache();
  console.log(`DUEL CHRONICLE ONLINE v4.9 server running on port ${PORT} (Persistent DB: ${Boolean(FIREBASE_DB_URL)})`);
});
