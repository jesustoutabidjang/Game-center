const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'server_state.json');
const FIREBASE_DB_URL = (process.env.FIREBASE_DB_URL || '').trim().replace(/\/$/, '');

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

let sharedState = null;
let cachedGetGzip = null;
let cachedStateBytes = 0;
let dbLoaded = false;
let dbLoadPromise = null;

if (fs.existsSync(DATA_FILE)) {
  try {
    sharedState = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (e) {}
}

function sanitizeState(st) {
  if (!st || typeof st !== 'object') return st;
  if (!Array.isArray(st.cards)) st.cards = [];
  if (!Array.isArray(st.synergies)) st.synergies = [];
  if (!Array.isArray(st.bosses)) st.bosses = [];
  if (!Array.isArray(st.quests)) st.quests = [];
  if (!Array.isArray(st.marketListings)) st.marketListings = [];
  if (!Array.isArray(st.vfxLibrary)) st.vfxLibrary = [];
  if (!Array.isArray(st.aiDifficulties)) st.aiDifficulties = [];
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

function upsertById(arr, item) {
  if (!Array.isArray(arr) || !item || !item.id) return;
  const idx = arr.findIndex(x => x && x.id === item.id);
  if (idx >= 0) arr[idx] = item;
  else arr.push(item);
}

function rebuildGetCacheFromJson(stateJson) {
  const payloadStr =
    '{"ok":true,"persistentDb":' +
    (FIREBASE_DB_URL ? 'true' : 'false') +
    ',"state":' +
    (stateJson || 'null') +
    '}';
  cachedStateBytes = Buffer.byteLength(payloadStr, 'utf8');
  cachedGetGzip = zlib.gzipSync(payloadStr, { level: 6 });
}

function sendCachedGetResponse(req, res) {
  if (!cachedGetGzip) {
    rebuildGetCacheFromJson(sharedState ? JSON.stringify(sharedState) : 'null');
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  if (acceptEnc.includes('gzip')) {
    res.setHeader('Content-Encoding', 'gzip');
    res.send(cachedGetGzip);
  } else {
    res.send(zlib.gunzipSync(cachedGetGzip));
  }
}

async function loadFromFirebaseIfConfigured() {
  if (!FIREBASE_DB_URL || dbLoaded) return;
  if (dbLoadPromise) return dbLoadPromise;
  dbLoadPromise = (async () => {
    try {
      const res = await fetch(`${FIREBASE_DB_URL}/duel_chronicle_state.json`);
      if (res.ok) {
        const text = await res.text();
        dbLoaded = true;
        if (text && text !== 'null') {
          const data = JSON.parse(text);
          if (data && Array.isArray(data.cards) && data.cards.length > 0) {
            sharedState = sanitizeState(data);
            const compactJson = JSON.stringify(sharedState);
            rebuildGetCacheFromJson(compactJson);
            try { fs.writeFileSync(DATA_FILE, compactJson); } catch (e) {}
            console.log(`Loaded Firebase state (${Math.round(cachedStateBytes / 1024)} KB raw, ${Math.round(cachedGetGzip.length / 1024)} KB gzip).`);
          }
        }
      }
    } catch (e) {
      console.error('Firebase load warning:', e.message);
    } finally {
      dbLoadPromise = null;
    }
  })();
  return dbLoadPromise;
}

let firebaseSaveInFlight = false;
let pendingFirebaseJson = null;

async function saveToFirebaseIfConfigured(compactJson) {
  if (!FIREBASE_DB_URL || !compactJson) return true;
  if (firebaseSaveInFlight) {
    pendingFirebaseJson = compactJson;
    return true;
  }
  firebaseSaveInFlight = true;
  let current = compactJson;
  let allOk = true;
  try {
    while (current) {
      pendingFirebaseJson = null;
      const res = await fetch(`${FIREBASE_DB_URL}/duel_chronicle_state.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: current
      });
      if (!res.ok) {
        console.error('Firebase PUT failed:', res.status);
        allOk = false;
      }
      current = pendingFirebaseJson;
    }
  } catch (e) {
    console.error('Firebase save warning:', e.message);
    allOk = false;
  } finally {
    firebaseSaveInFlight = false;
  }
  return allOk;
}

app.get('/api/health', (req, res) => {
  const mem = process.memoryUsage();
  res.json({
    ok: true,
    version: 'v4.11',
    rssMB: Math.round(mem.rss / 1048576),
    heapUsedMB: Math.round(mem.heapUsed / 1048576),
    stateRawKB: Math.round(cachedStateBytes / 1024),
    stateGzipKB: cachedGetGzip ? Math.round(cachedGetGzip.length / 1024) : 0,
    persistentDb: Boolean(FIREBASE_DB_URL)
  });
});

app.get('/api/state', async (req, res) => {
  await loadFromFirebaseIfConfigured();
  const since = Number(req.query.since || 0);
  if (since > 0 && sharedState && Number(sharedState.updatedAt || 0) <= since) {
    res.json({ ok: true, unchanged: true, persistentDb: Boolean(FIREBASE_DB_URL) });
    return;
  }
  sendCachedGetResponse(req, res);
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
      if (a.upsertCard) upsertById(sharedState.cards, a.upsertCard);
      if (a.deleteCardId) sharedState.cards = sharedState.cards.filter(c => c && c.id !== a.deleteCardId);

      if (Array.isArray(a.synergies)) sharedState.synergies = a.synergies;
      if (a.upsertSynergy) upsertById(sharedState.synergies, a.upsertSynergy);
      if (a.deleteSynergyId) sharedState.synergies = sharedState.synergies.filter(s => s && s.id !== a.deleteSynergyId);

      if (Array.isArray(a.bosses)) sharedState.bosses = a.bosses;
      if (a.upsertBoss) upsertById(sharedState.bosses, a.upsertBoss);
      if (a.deleteBossId) sharedState.bosses = sharedState.bosses.filter(b => b && b.id !== a.deleteBossId);

      if (Array.isArray(a.quests)) sharedState.quests = a.quests;
      if (a.upsertQuest) upsertById(sharedState.quests, a.upsertQuest);
      if (a.deleteQuestId) sharedState.quests = sharedState.quests.filter(q => q && q.id !== a.deleteQuestId);

      if (Array.isArray(a.aiDifficulties)) sharedState.aiDifficulties = a.aiDifficulties;
      if (a.upsertAI) upsertById(sharedState.aiDifficulties, a.upsertAI);
      if (a.deleteAIId) sharedState.aiDifficulties = sharedState.aiDifficulties.filter(d => d && d.id !== a.deleteAIId);

      if (a.elementEffects) sharedState.elementEffects = a.elementEffects;

      if (Array.isArray(a.vfxLibrary)) sharedState.vfxLibrary = a.vfxLibrary;
      if (a.upsertVfx) upsertById(sharedState.vfxLibrary, a.upsertVfx);
      if (a.deleteVfxId) sharedState.vfxLibrary = sharedState.vfxLibrary.filter(v => v && v.id !== a.deleteVfxId);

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

  let firebaseOk = true;
  if (sharedState) {
    sharedState.updatedAt = Date.now();
    sharedState = sanitizeState(sharedState);
    const compactJson = JSON.stringify(sharedState);
    rebuildGetCacheFromJson(compactJson);
    try { fs.writeFileSync(DATA_FILE, compactJson); } catch (e) {}
    firebaseOk = await saveToFirebaseIfConfigured(compactJson);
  }

  if (scope === 'restore' || scope === 'seed') {
    sendCachedGetResponse(req, res);
  } else {
    res.json({
      ok: firebaseOk,
      updatedAt: sharedState ? Number(sharedState.updatedAt || Date.now()) : Date.now(),
      persistentDb: Boolean(FIREBASE_DB_URL)
    });
  }
});

app.listen(PORT, async () => {
  await loadFromFirebaseIfConfigured();
  if (sharedState && !cachedGetGzip) {
    rebuildGetCacheFromJson(JSON.stringify(sharedState));
  }
  console.log(`DUEL CHRONICLE ONLINE v4.11 server running on port ${PORT} (Persistent DB: ${Boolean(FIREBASE_DB_URL)})`);
});
