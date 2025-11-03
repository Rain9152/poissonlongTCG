const express = require('express');
const jwt = require('jsonwebtoken');
const bodyParser = require('body-parser');
const bcrypt = require('bcrypt');
const sqlite3 = require('sqlite3').verbose();

const app = express();
const cors = require('cors');
app.use(cors());
app.use(bodyParser.json());

const SECRET = 'SECRET_KEY';

// --- Initialisation de la base SQLite ---
const db = new sqlite3.Database('./users.db', (err) => {
  if (err) console.error('Erreur base SQLite :', err.message);
  else console.log('Base SQLite connectée.');
});

// Création de la table users si elle n’existe pas
db.run(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE,
    password TEXT,
    coins INTEGER DEFAULT 0
  )
`);

// Table pour stocker le dernier coffre ouvert par utilisateur
db.run(`
  CREATE TABLE IF NOT EXISTS coffres (
    user_id INTEGER UNIQUE,
    last_open INTEGER,
    FOREIGN KEY(user_id) REFERENCES users(id)
  )
`);

// Table pour stocker l'inventaire (simple strings pour l'instant)
db.run(`
  CREATE TABLE IF NOT EXISTS inventaire (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    item TEXT,
    FOREIGN KEY(user_id) REFERENCES users(id)
  )
`);


app.post('/register', async (req, res) => {
  const { username, password } = req.body;
if (!username || !password) return res.status(400).json({ error: 'Username et password requis' });
  db.get('SELECT * FROM users WHERE username = ?', [username], async (err, row) => {
  if (row) return res.status(400).json({ error: 'Utilisateur déjà existant' });
    const hashedPassword = await bcrypt.hash(password, 10);
    db.run('INSERT INTO users (username, password) VALUES (?, ?)', [username, hashedPassword], function (err) {
    if (err) return res.status(500).json({ error: 'Erreur lors de la création' });    res.status(201).json({ message: 'Utilisateur créé avec succès' });    });
  });
});

app.post('/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Username et password requis' });

  db.get('SELECT * FROM users WHERE username = ?', [username], async (err, user) => { // ici 'user' ok
    if (err) return res.status(500).json({ error: 'Erreur BDD' });
    if (!user) return res.status(401).json({ error: 'Utilisateur non trouvé' });

    const isValid = await bcrypt.compare(password, user.password);
    if (!isValid) return res.status(401).json({ error: 'Mot de passe invalide' });

    const token = jwt.sign({ id: user.id }, SECRET, { expiresIn: '1h' });
    res.json({ token });
  });
});


app.get('/protected', (req, res) => {
  const authHeader = req.headers.authorization;
if (!authHeader) return res.status(401).json({ error: 'Token manquant' });
  const token = authHeader.split(' ')[1];
  try {
    const payload = jwt.verify(token, SECRET);
res.json({ message: `Bonjour utilisateur #${payload.id}` });  } catch {
if (!authHeader) return res.status(401).json({ error: 'Token invalide' });
  }
});

function generateItem() {
  const rand = Math.random() * 100;
  let rarity;
  if (rand < 1) rarity = "Légendaire";
  else if (rand < 5) rarity = "Epique";
  else if (rand < 20) rarity = "Rare";
  else if (rand < 50) rarity = "Peu commune";
  else rarity = "Commune";

  const items = {
    "Commune": ["Potion de vie", "Petit or", "Pierre basique"],
    "Peu commune": ["Potion mana", "Or moyen", "Pierre rare"],
    "Rare": ["Épée rare", "Anneau magique", "Bouclier rare"],
    "Epique": ["Épée épique", "Armure épique", "Amulette épique"],
    "Légendaire": ["Excalibur", "Dragon gem", "Cape légendaire"]
  };

  const itemList = items[rarity];
  const item = itemList[Math.floor(Math.random() * itemList.length)];
  return { item, rarity };
}
const COFFRE_COOLDOWN = 6 * 60 * 60 * 1000; // 12h en ms

function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
if (!token) return res.status(401).json({ error: 'Token manquant' });
  try {
    const payload = jwt.verify(token, SECRET);
    req.user = payload; // contient l'id de l'utilisateur
    next();
  } catch {
  res.status(403).json({ error: 'Token invalide ou expiré' });  }
}


app.get("/coffre", authenticateToken, (req, res) => {
  const userId = req.user.id;
  const now = Date.now();

  db.get("SELECT last_open FROM coffres WHERE user_id = ?", [userId], (err, row) => {
if (err) return res.status(500).json({ error: "Erreur base" });

    if (!row) {
      db.run("INSERT INTO coffres(user_id, last_open) VALUES (?, ?)", [userId, 0]);
      row = { last_open: 0 };
    }

    const lastOpen = row.last_open;
    const remaining = COFFRE_COOLDOWN - (now - lastOpen);

    if (remaining > 0) return res.json({ available: false, remaining });

    // Coffre disponible → générer un item
    const { item, rarity } = generateItem();

    // Vérifier si l'utilisateur a déjà cet item
    db.get(
      "SELECT * FROM inventaire WHERE user_id = ? AND item = ?",
      [userId, `${item} (${rarity})`],
      (err, existing) => {
if (err) return res.status(500).json({ error: "Erreur base" });

        if (existing) {
          // Double → donner des coins selon rareté
          const coinsMap = {
            "Commune": 10,
            "Peu commune": 20,
            "Rare": 50,
            "Epique": 100,
            "Légendaire": 500
          };
          const coins = coinsMap[rarity] || 0;

          db.run("UPDATE users SET coins = coins + ? WHERE id = ?", [coins, userId]);
          db.run("UPDATE coffres SET last_open = ? WHERE user_id = ?", [now, userId]);

          return res.json({ available: true, duplicate: true, coins, item, rarity, remaining: COFFRE_COOLDOWN });
        }

        // Sinon → ajouter l'item normalement
        db.run("INSERT INTO inventaire(user_id, item) VALUES (?, ?)", [userId, `${item} (${rarity})`]);
        db.run("UPDATE coffres SET last_open = ? WHERE user_id = ?", [now, userId]);

        res.json({ available: true, duplicate: false, item, rarity, remaining: COFFRE_COOLDOWN });
      }
    );
  });
});

app.get("/coffre/remaining", authenticateToken, (req, res) => {
  const userId = req.user.id;
  const now = Date.now();

  db.get("SELECT last_open FROM coffres WHERE user_id = ?", [userId], (err, row) => {
    if (err) return res.status(500).json({ error: "Erreur base" });

    if (!row) {
      // L'utilisateur n'a jamais ouvert de coffre
      return res.json({ remaining: 0, available: true });
    }

    const lastOpen = row.last_open;
    const remaining = COFFRE_COOLDOWN - (now - lastOpen);

    if (remaining <= 0) {
      return res.json({ remaining: 0, available: true });
    } else {
      return res.json({ remaining, available: false });
    }
  });
});


app.get("/inventaire", authenticateToken, (req, res) => {
  const userId = req.user.id;

  db.all("SELECT item FROM inventaire WHERE user_id = ?", [userId], (err, rows) => {
if (err) return res.status(500).json({ error: "Erreur base" });
    const items = rows.map(r => r.item);
    res.json({ items });
  });
});

app.get("/coins", authenticateToken, (req, res) => {
  const userId = req.user.id;
  db.get("SELECT coins FROM users WHERE id = ?", [userId], (err, row) => {
    if (err) return res.status(500).json({ error: "Erreur base" });
    if (!row) return res.status(404).json({ error: "Utilisateur non trouvé" });
    res.json({ coins: row.coins || 0 });
  });
});




app.listen(3000, () => console.log('Serveur en ligne sur http://localhost:3000'));
