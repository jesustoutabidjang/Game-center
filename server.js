const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'server_state.json');

app.use(cors());
app.use(express.json({ limit: '25mb' }));
app.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate'); next(); });
app.use(express.static(path.join(__dirname, 'public')));

let sharedState = null;
if (fs.existsSync(DATA_FILE)) {
  try { sharedState = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) {}
}

function mergeServerState(current, incoming, actorId) {
  if (!current || !current.cards) return incoming;
  const merged = { ...current };

  // 1. Merge players by latest updatedAt (so Friend A & Friend B never overwrite each other)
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

  // 2. Always accept newer admin config (cards, settings, synergies, bosses, quests, password)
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

  // 3. Accept newer market listings and PvP rooms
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

app.get('/api/state', (req, res) => {
  res.json({ ok: true, state: sharedState });
});

app.post('/api/state', (req, res) => {
  const payload = req.body && req.body.state ? req.body.state : req.body;
  const actorId = req.body && req.body.actorId ? req.body.actorId : null;
  if (payload && payload.cards) {
    sharedState = mergeServerState(sharedState, payload, actorId);
    try {
      fs.writeFileSync(DATA_FILE, JSON.stringify(sharedState, null, 2));
    } catch (e) {}
  }
  res.json({ ok: true, updatedAt: sharedState ? sharedState.updatedAt : Date.now(), state: sharedState });
});

app.listen(PORT, () => {
  console.log(`DUEL CHRONICLE ONLINE shared server running on port ${PORT}`);
});
