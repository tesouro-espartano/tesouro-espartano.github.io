'use strict';

const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const {
  db,
  queryAll,
  queryOne,
  execute,
  initDb,
  TREASURY_USERNAME,
  AVAILABLE_OWNERS,
  getSettingNumber,
  getSettingsMap,
} = require('./db');

const PORT = Number(process.env.PORT) || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'tme-dev-secret-local-change-in-production';
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';
const CURRENCY_META = { moeda: 'dracma-real', simbolo: 'Dρ' };
const VALID_CATEGORIES = new Set(['casa', 'fazenda', 'lote']);
const MAX_IMAGE_LENGTH = 3_500_000;

const TREASURY_BUYBACK_TABLE = {
  'minerio-ferro': { name: 'Minério de Ferro', basePrice: 30 },
  'terra-rara': { name: 'Terras Raras', basePrice: 120 },
  'saca-trigo': { name: 'Saca de Trigo', basePrice: 22 },
};

if (!process.env.JWT_SECRET) {
  console.warn('[AVISO] JWT_SECRET não definido — usando fallback local apenas para desenvolvimento.');
}

const app = express();

app.use((req, res, next) => {
  res.header("Access-Control-Allow-Origin", "*");
  res.header("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.header("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

app.use(cors());
app.use(express.json({ limit: '5mb' }));

function publicUser(row) {
  return {
    id: Number(row.id),
    username: row.username,
    balance: Number(row.balance) || 0,
    role: row.role,
  };
}

function signToken(user) {
  return jwt.sign(
    { sub: user.id, username: user.username, role: user.role },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );
}

function parseAmount(raw) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return null;
  const rounded = Math.round(num * 100) / 100;
  return rounded > 0 ? rounded : null;
}

function sanitizeImageUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  if (value.length > MAX_IMAGE_LENGTH) {
    throw httpError(400, 'Imagem muito grande. Use uma imagem menor ou URL externa.');
  }
  const isHttp = /^https?:\/\//i.test(value);
  const isRelative = /^\.?\/[a-zA-Z0-9_\-./]+$/.test(value);
  const isBase64Img = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=]+$/i.test(value);
  if (!isHttp && !isRelative && !isBase64Img) {
    throw httpError(400, 'Formato de imagem inválido (use URL http/https, caminho relativo ou base64 de imagem).');
  }
  return value;
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function getCurrentCycleKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

async function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token Bearer ausente.' });
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    return res.status(401).json({ error: 'Token inválido.' });
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = await queryOne(
      'SELECT id, username, balance, role FROM users WHERE id = ?',
      [payload.sub]
    );

    if (!user || user.role === 'tesouro') {
      return res.status(401).json({ error: 'Sessão inválida.' });
    }

    req.user = publicUser(user);
    return next();
  } catch {
    return res.status(401).json({ error: 'Token expirado ou inválido.' });
  }
}

function adminMiddleware(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Acesso restrito a administradores do Império Espartano.' });
  }
  return next();
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'tesouro-monetario-espartano', db: 'turso', ...CURRENCY_META });
});

// ==================== AUTENTICAÇÃO ====================

app.post('/api/register', async (req, res) => {
  try {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');

    if (username.length < 3 || username.length > 32) {
      return res.status(400).json({ error: 'Usuário deve ter entre 3 e 32 caracteres.' });
    }
    if (username.startsWith('@') || username.toLowerCase() === TREASURY_USERNAME.toLowerCase()) {
      return res.status(400).json({ error: 'Nome de usuário reservado.' });
    }
    if (password.length < 4 || password.length > 128) {
      return res.status(400).json({ error: 'Senha deve ter entre 4 e 128 caracteres.' });
    }

    const existingUser = await queryOne(
      'SELECT id FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1',
      [username]
    );
    if (existingUser) {
      return res.status(409).json({ error: 'Este guerreiro já está registrado.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const hasAdmin = await queryOne("SELECT id FROM users WHERE role = 'admin' LIMIT 1");
    const assignedRole = hasAdmin ? 'cidadao' : 'admin';

    const info = await execute(
      'INSERT INTO users (username, password_hash, balance, role) VALUES (?, ?, 0, ?)',
      [username, passwordHash, assignedRole]
    );

    const created = await queryOne(
      'SELECT id, username, balance, role FROM users WHERE id = ?',
      [Number(info.lastInsertRowid)]
    );
    const user = publicUser(created);
    const token = signToken(user);

    return res.status(201).json({ token, user, ...CURRENCY_META });
  } catch (err) {
    if (String(err?.message || '').includes('UNIQUE')) {
      return res.status(409).json({ error: 'Este guerreiro já está registrado.' });
    }
    console.error('[POST /api/register]', err);
    return res.status(500).json({ error: 'Erro interno ao registrar conta.' });
  }
});

app.post('/api/login', async (req, res) => {
  try {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');

    if (!username || !password) {
      return res.status(400).json({ error: 'Informe usuário e senha.' });
    }

    let row = await queryOne(
      'SELECT id, username, password_hash, balance, role FROM users WHERE username = ?',
      [username]
    );
    if (!row) {
      row = await queryOne(
        'SELECT id, username, password_hash, balance, role FROM users WHERE LOWER(username) = LOWER(?)',
        [username]
      );
    }

    if (!row || row.role === 'tesouro') {
      return res.status(401).json({ error: 'Credenciais inválidas.' });
    }

    const valid = await bcrypt.compare(password, row.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Credenciais inválidas.' });
    }

    const user = publicUser(row);
    const token = signToken(user);

    return res.json({ token, user, ...CURRENCY_META });
  } catch (err) {
    console.error('[POST /api/login]', err);
    return res.status(500).json({ error: 'Erro interno ao autenticar.' });
  }
});

// ==================== ROTAS PÚBLICAS ====================

app.get('/api/settings', async (_req, res) => {
  try {
    const settings = await getSettingsMap();
    return res.json({ ...settings, ...CURRENCY_META });
  } catch (err) {
    console.error('[GET /api/settings]', err);
    return res.status(500).json({ error: 'Erro ao consultar configurações.' });
  }
});

app.get('/api/news', async (req, res) => {
  try {
    const rawLimit = Number(req.query.limit);
    const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 50;
    const rows = await queryAll(
      'SELECT id, title, summary, image_url, author, created_at FROM news ORDER BY id DESC LIMIT ?',
      [limit]
    );
    return res.json({ news: rows });
  } catch (err) {
    console.error('[GET /api/news]', err);
    return res.status(500).json({ error: 'Erro ao listar notícias.' });
  }
});

app.get('/api/news/:id', async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: 'ID de notícia inválido.' });
    }
    const article = await queryOne(
      'SELECT id, title, summary, content, image_url, author, created_at FROM news WHERE id = ?',
      [id]
    );
    if (!article) {
      return res.status(404).json({ error: 'Notícia não encontrada.' });
    }
    return res.json({ article });
  } catch (err) {
    console.error('[GET /api/news/:id]', err);
    return res.status(500).json({ error: 'Erro ao carregar notícia.' });
  }
});

// Rota /api/mural (evita bloqueio do Brave Shields / AdBlock em URLs com "/ads/")
async function handleListMural(_req, res) {
  try {
    const rows = await queryAll(
      `SELECT
         a.id, a.title, a.category, a.price, a.description, a.details, a.author,
         a.property_id, a.inventory_id, a.item_quantity, a.status, a.created_at,
         p.name AS property_name, p.category AS property_category, p.location AS property_location,
         i.item_name AS inventory_item_name, i.category AS inventory_item_category
       FROM ads a
       LEFT JOIN properties p ON p.id = a.property_id
       LEFT JOIN inventory i ON i.id = a.inventory_id
       WHERE a.status = 'active'
       ORDER BY a.id DESC
       LIMIT 50`
    );
    return res.json({ mural: rows || [], ads: rows || [] });
  } catch (err) {
    console.error('[GET /api/mural]', err);
    return res.status(500).json({ error: 'Erro ao carregar anúncios.' });
  }
}

app.get('/api/mural', handleListMural);
app.get('/api/ads', handleListMural);

app.get('/api/shop', async (_req, res) => {
  try {
    const inflationRate = await getSettingNumber('inflation_rate', 0);
    const rows = await queryAll(
      'SELECT id, name, description, price, category, stock, image_url, created_at FROM shop_items ORDER BY id DESC'
    );

    const factor = 1 + inflationRate / 100;
    const items = rows.map((item) => ({
      ...item,
      id: Number(item.id),
      stock: Number(item.stock),
      base_price: Number(item.price),
      adjusted_price: Math.max(0.01, Math.round(Number(item.price) * factor * 100) / 100),
    }));

    return res.json({ inflation_rate: inflationRate, ...CURRENCY_META, items });
  } catch (err) {
    console.error('[GET /api/shop]', err);
    return res.status(500).json({ error: 'Erro ao listar itens da loja.' });
  }
});

app.get('/api/leaderboard', async (_req, res) => {
  try {
    const rows = await queryAll(
      "SELECT id, username, balance, role FROM users WHERE role != 'tesouro' ORDER BY balance DESC, username ASC"
    );
    return res.json({
      ...CURRENCY_META,
      leaderboard: rows.map((row, idx) => ({
        rank: idx + 1,
        ...publicUser(row),
      })),
    });
  } catch (err) {
    console.error('[GET /api/leaderboard]', err);
    return res.status(500).json({ error: 'Erro ao carregar leaderboard.' });
  }
});

// ==================== ROTAS AUTENTICADAS ====================

app.get('/api/me', authMiddleware, (req, res) => {
  return res.json({ user: req.user, ...CURRENCY_META });
});

// Inventário completo do usuário: saldo + propriedades + itens comprados
app.get('/api/inventory', authMiddleware, async (req, res) => {
  try {
    const [properties, items] = await Promise.all([
      queryAll(
        `SELECT p.id, p.name, p.category, p.location, COALESCE(u.username, p.owner) AS owner, p.owner_id, p.price_or_rent, p.yield_or_detail, p.weekly_amount
         FROM properties p
         LEFT JOIN users u ON u.id = p.owner_id
         WHERE p.owner_id = ? OR (p.owner_id IS NULL AND LOWER(p.owner) = LOWER(?))
         ORDER BY p.category ASC, p.id ASC`,
        [req.user.id, req.user.username]
      ),
      queryAll(
        `SELECT id, shop_item_id, item_name, category, description, image_url, quantity, acquired_at
         FROM inventory
         WHERE (owner_id = ? OR (owner_id IS NULL AND LOWER(owner) = LOWER(?))) AND quantity > 0
         ORDER BY id DESC`,
        [req.user.id, req.user.username]
      ),
    ]);

    return res.json({
      balance: req.user.balance,
      username: req.user.username,
      properties: properties || [],
      items: (items || []).map((it) => ({
        ...it,
        id: Number(it.id),
        quantity: Number(it.quantity),
      })),
      ...CURRENCY_META,
    });
  } catch (err) {
    console.error('[GET /api/inventory]', err);
    return res.status(500).json({ error: 'Erro ao carregar inventário.' });
  }
});

// Compra real de item da Loja do Império (vai direto para o inventário)
app.post('/api/shop/:id/buy', authMiddleware, async (req, res) => {
  try {
    const shopItemId = Number(req.params.id);
    const quantity = Math.max(1, Math.min(50, Math.floor(Number(req.body?.quantity) || 1)));
    if (!Number.isInteger(shopItemId) || shopItemId <= 0) {
      return res.status(400).json({ error: 'ID de item inválido.' });
    }

    const inflationRate = await getSettingNumber('inflation_rate', 0);
    const factor = Math.max(0.5, 1 + inflationRate / 100);

    const tx = await db.transaction('write');
    try {
      const itemRes = await tx.execute({
        sql: 'SELECT id, name, description, price, category, stock, image_url FROM shop_items WHERE id = ?',
        args: [shopItemId],
      });
      const item = itemRes.rows[0];
      if (!item) throw httpError(404, 'Item não encontrado na loja.');
      if (Number(item.stock) < quantity) {
        throw httpError(409, `Estoque insuficiente (disponível: ${item.stock}).`);
      }

      const unitPrice = Math.max(0.01, Math.round(Number(item.price) * factor * 100) / 100);
      const totalPrice = Math.round(unitPrice * quantity * 100) / 100;

      const buyerRes = await tx.execute({
        sql: 'SELECT id, username, balance FROM users WHERE id = ?',
        args: [req.user.id],
      });
      const buyer = buyerRes.rows[0];
      if (!buyer || Number(buyer.balance) < totalPrice) {
        throw httpError(400, 'Saldo insuficiente em dracmas-reais (Dρ).');
      }

      const treasuryRes = await tx.execute({
        sql: 'SELECT id, username FROM users WHERE username = ?',
        args: [TREASURY_USERNAME],
      });
      const treasury = treasuryRes.rows[0];
      if (!treasury) throw httpError(500, 'Conta do Tesouro não encontrada.');

      const debit = await tx.execute({
        sql: 'UPDATE users SET balance = ROUND(balance - ?, 2) WHERE id = ? AND balance >= ?',
        args: [totalPrice, buyer.id, totalPrice],
      });
      if (debit.rowsAffected !== 1) throw httpError(400, 'Saldo insuficiente.');

      const stockUpd = await tx.execute({
        sql: 'UPDATE shop_items SET stock = stock - ? WHERE id = ? AND stock >= ?',
        args: [quantity, item.id, quantity],
      });
      if (stockUpd.rowsAffected !== 1) throw httpError(409, 'Estoque esgotado.');

      await tx.execute({
        sql: 'UPDATE users SET balance = ROUND(balance + ?, 2) WHERE id = ?',
        args: [totalPrice, treasury.id],
      });

      // Agrupa no inventário se já possuir o mesmo item da loja
      const existingInv = await tx.execute({
        sql: 'SELECT id FROM inventory WHERE LOWER(owner) = LOWER(?) AND shop_item_id = ? LIMIT 1',
        args: [buyer.username, item.id],
      });
      if (existingInv.rows[0]) {
        await tx.execute({
          sql: 'UPDATE inventory SET quantity = quantity + ? WHERE id = ?',
          args: [quantity, existingInv.rows[0].id],
        });
      } else {
        await tx.execute({
          sql: `INSERT INTO inventory (owner, shop_item_id, item_name, category, description, image_url, quantity)
                VALUES (?, ?, ?, ?, ?, ?, ?)`,
          args: [buyer.username, item.id, item.name, item.category || 'Geral', item.description || '', item.image_url || '', quantity],
        });
      }

      const txInfo = await tx.execute({
        sql: 'INSERT INTO transactions (sender, receiver, amount, type, description) VALUES (?, ?, ?, ?, ?)',
        args: [buyer.username, treasury.username, totalPrice, 'shop_buy', `Compra na Loja: ${quantity}x ${item.name}`],
      });

      const updatedBuyer = await tx.execute({
        sql: 'SELECT balance FROM users WHERE id = ?',
        args: [buyer.id],
      });

      await tx.commit();
      return res.status(200).json({
        ok: true,
        item: item.name,
        quantity,
        total_price: totalPrice,
        balance: Number(updatedBuyer.rows[0].balance),
        transaction_id: Number(txInfo.lastInsertRowid),
        ...CURRENCY_META,
      });
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[POST /api/shop/:id/buy]', err);
    return res.status(500).json({ error: 'Erro na compra do item.' });
  }
});

// Publicação no Mural da Ágora com vínculo opcional/real de propriedade ou item do inventário
async function handleCreateMural(req, res) {
  try {
    const title = String(req.body?.title || '').trim();
    const category = String(req.body?.category || 'Serviços / Outros').trim();
    const description = String(req.body?.description || '').trim();
    const details = String(req.body?.details || '').trim().slice(0, 2000);
    const rawPrice = req.body?.price;
    const price = rawPrice === null || rawPrice === '' || rawPrice === undefined ? null : Number(rawPrice);
    const author = req.user.username;

    const propertyId = req.body?.property_id ? String(req.body.property_id).trim() : null;
    const inventoryId = req.body?.inventory_id ? Number(req.body.inventory_id) : null;
    const itemQuantity = Math.max(1, Math.floor(Number(req.body?.item_quantity) || 1));

    if (!title || !description) {
      return res.status(400).json({ error: 'Título e resumo são obrigatórios.' });
    }
    if (price !== null && (!Number.isFinite(price) || price < 0)) {
      return res.status(400).json({ error: 'Preço inválido.' });
    }
    if (propertyId && inventoryId) {
      return res.status(400).json({ error: 'Vincule apenas uma propriedade OU um item por anúncio.' });
    }

    if (propertyId) {
      const prop = await queryOne('SELECT id, owner FROM properties WHERE id = ?', [propertyId]);
      if (!prop) return res.status(404).json({ error: 'Propriedade selecionada não encontrada.' });
      if (String(prop.owner).toLowerCase() !== author.toLowerCase()) {
        return res.status(403).json({ error: 'Você só pode anunciar propriedades que pertencem a você.' });
      }
    }

    if (inventoryId) {
      const inv = await queryOne('SELECT id, owner, quantity FROM inventory WHERE id = ?', [inventoryId]);
      if (!inv) return res.status(404).json({ error: 'Item do inventário não encontrado.' });
      if (String(inv.owner).toLowerCase() !== author.toLowerCase()) {
        return res.status(403).json({ error: 'Você só pode anunciar itens do seu próprio inventário.' });
      }
      if (Number(inv.quantity) < itemQuantity) {
        return res.status(400).json({ error: `Quantidade indisponível no inventário (atual: ${inv.quantity}).` });
      }
    }

    const insert = await execute(
      `INSERT INTO ads (title, category, price, description, details, author, property_id, inventory_id, item_quantity, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
      [
        title.slice(0, 80),
        category.slice(0, 60),
        price,
        description.slice(0, 260),
        details,
        author,
        propertyId,
        inventoryId,
        itemQuantity,
      ]
    );

    return res.status(201).json({
      ok: true,
      ad: {
        id: Number(insert.lastInsertRowid),
        title: title.slice(0, 80),
        category: category.slice(0, 60),
        price,
        description: description.slice(0, 260),
        details,
        author,
        property_id: propertyId,
        inventory_id: inventoryId,
        item_quantity: itemQuantity,
        status: 'active',
      },
    });
  } catch (err) {
    console.error('[POST /api/mural]', err);
    return res.status(500).json({ error: 'Erro ao publicar anúncio.' });
  }
}

app.post('/api/mural', authMiddleware, handleCreateMural);
app.post('/api/ads', authMiddleware, handleCreateMural);

async function handleDeleteMural(req, res) {
  try {
    const adId = Number(req.params.id);
    if (!Number.isInteger(adId) || adId <= 0) {
      return res.status(400).json({ error: 'ID de anúncio inválido.' });
    }

    const ad = await queryOne('SELECT id, author FROM ads WHERE id = ?', [adId]);
    if (!ad) {
      return res.status(404).json({ error: 'Anúncio não encontrado.' });
    }

    const isOwner = String(ad.author || '').toLowerCase() === String(req.user.username || '').toLowerCase();
    const isAdmin = req.user.role === 'admin';
    if (!isOwner && !isAdmin) {
      return res.status(403).json({ error: 'Apenas o dono ou administrador pode apagar este anúncio.' });
    }

    await execute('DELETE FROM ads WHERE id = ?', [adId]);
    return res.json({ ok: true, id: adId });
  } catch (err) {
    console.error('[DELETE /api/mural/:id]', err);
    return res.status(500).json({ error: 'Erro ao apagar anúncio.' });
  }
}

app.delete('/api/mural/:id', authMiddleware, handleDeleteMural);
app.delete('/api/ads/:id', authMiddleware, handleDeleteMural);

// Compra atômica de anúncio com transferência automática de propriedade ou item
async function handleBuyMural(req, res) {
  try {
    const adId = Number(req.params.id);
    if (!Number.isInteger(adId) || adId <= 0) {
      return res.status(400).json({ error: 'ID de anúncio inválido.' });
    }

    const tx = await db.transaction('write');
    try {
      const adRes = await tx.execute({
        sql: `SELECT id, title, price, author, property_id, inventory_id, item_quantity, status
              FROM ads WHERE id = ?`,
        args: [adId],
      });
      const ad = adRes.rows[0];
      if (!ad) throw httpError(404, 'Anúncio não encontrado.');
      if (ad.status !== 'active') throw httpError(409, 'Este anúncio já foi encerrado.');

      const price = Number(ad.price);
      if (!Number.isFinite(price) || price <= 0) {
        throw httpError(400, 'Anúncios "A combinar" exigem negociação direta (.pay).');
      }

      if (String(ad.author).toLowerCase() === String(req.user.username).toLowerCase()) {
        throw httpError(400, 'Você não pode comprar o próprio anúncio.');
      }

      const buyerRes = await tx.execute({
        sql: 'SELECT id, username, balance FROM users WHERE id = ?',
        args: [req.user.id],
      });
      const buyer = buyerRes.rows[0];
      if (!buyer || Number(buyer.balance) < price) {
        throw httpError(400, 'Saldo insuficiente em dracmas-reais (Dρ).');
      }

      const sellerRes = await tx.execute({
        sql: 'SELECT id, username FROM users WHERE LOWER(username) = LOWER(?)',
        args: [ad.author],
      });
      const seller = sellerRes.rows[0];
      if (!seller) throw httpError(404, 'Vendedor não encontrado.');

      let transferNote = '';

      // 1) Se tiver propriedade vinculada, transfere a posse atomicamente
      if (ad.property_id) {
        const propRes = await tx.execute({
          sql: 'SELECT id, name, owner FROM properties WHERE id = ?',
          args: [ad.property_id],
        });
        const prop = propRes.rows[0];
        if (!prop || String(prop.owner).toLowerCase() !== String(seller.username).toLowerCase()) {
          throw httpError(409, 'O vendedor não possui mais esta propriedade.');
        }

        const propUpd = await tx.execute({
          sql: 'UPDATE properties SET owner = ?, owner_id = ? WHERE id = ? AND (owner_id = ? OR LOWER(owner) = LOWER(?))',
          args: [buyer.username, prop.id, seller.username],
        });
        if (propUpd.rowsAffected !== 1) {
          throw httpError(409, 'Falha ao transferir propriedade — verifique a disponibilidade.');
        }
        transferNote = ` · Propriedade transferida: ${prop.name}`;
      }

      // 2) Se tiver item do inventário vinculado, move a quantidade do vendedor para o comprador
      if (ad.inventory_id) {
        const qty = Math.max(1, Number(ad.item_quantity) || 1);
        const invRes = await tx.execute({
          sql: 'SELECT id, owner, shop_item_id, item_name, category, description, quantity FROM inventory WHERE id = ?',
          args: [ad.inventory_id],
        });
        const inv = invRes.rows[0];
        if (!inv || String(inv.owner).toLowerCase() !== String(seller.username).toLowerCase() || Number(inv.quantity) < qty) {
          throw httpError(409, 'O vendedor não possui mais a quantidade anunciada deste item.');
        }

        const dec = await tx.execute({
          sql: 'UPDATE inventory SET quantity = quantity - ? WHERE id = ? AND quantity >= ?',
          args: [qty, inv.id, qty],
        });
        if (dec.rowsAffected !== 1) {
          throw httpError(409, 'Estoque do item do vendedor indisponível.');
        }

        // Remove linha zerada para manter o inventário limpo
        await tx.execute({
          sql: 'DELETE FROM inventory WHERE id = ? AND quantity <= 0',
          args: [inv.id],
        });

        const buyerExisting = await tx.execute({
          sql: 'SELECT id FROM inventory WHERE LOWER(owner) = LOWER(?) AND LOWER(item_name) = LOWER(?) LIMIT 1',
          args: [buyer.username, inv.item_name],
        });
        if (buyerExisting.rows[0]) {
          await tx.execute({
            sql: 'UPDATE inventory SET quantity = quantity + ? WHERE id = ?',
            args: [qty, buyerExisting.rows[0].id],
          });
        } else {
          await tx.execute({
            sql: `INSERT INTO inventory (owner, shop_item_id, item_name, category, description, quantity)
                  VALUES (?, ?, ?, ?, ?, ?)`,
            args: [buyer.username, inv.shop_item_id || null, inv.item_name, inv.category || 'Geral', inv.description || '', qty],
          });
        }
        transferNote = ` · Item transferido: ${qty}x ${inv.item_name}`;
      }

      const debit = await tx.execute({
        sql: 'UPDATE users SET balance = ROUND(balance - ?, 2) WHERE id = ? AND balance >= ?',
        args: [price, buyer.id, price],
      });
      if (debit.rowsAffected !== 1) {
        throw httpError(400, 'Saldo insuficiente em dracmas-reais (Dρ).');
      }

      const lockAd = await tx.execute({
        sql: "UPDATE ads SET status = 'sold' WHERE id = ? AND status = 'active'",
        args: [ad.id],
      });
      if (lockAd.rowsAffected !== 1) {
        throw httpError(409, 'Anúncio não está mais disponível.');
      }

      await tx.execute({
        sql: 'UPDATE users SET balance = ROUND(balance + ?, 2) WHERE id = ?',
        args: [price, seller.id],
      });

      const txInfo = await tx.execute({
        sql: 'INSERT INTO transactions (sender, receiver, amount, type, description) VALUES (?, ?, ?, ?, ?)',
        args: [buyer.username, seller.username, price, 'ad_buy', `Compra no Mural: ${ad.title}${transferNote}`],
      });

      const updatedBuyer = await tx.execute({
        sql: 'SELECT balance FROM users WHERE id = ?',
        args: [buyer.id],
      });

      await tx.commit();

      return res.status(200).json({
        ok: true,
        ad_id: ad.id,
        transferred: Boolean(ad.property_id || ad.inventory_id),
        transfer_note: transferNote.replace(/^ · /, ''),
        balance: Number(updatedBuyer.rows[0].balance),
        transaction_id: Number(txInfo.lastInsertRowid),
        ...CURRENCY_META,
      });
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[POST /api/mural/:id/buy]', err);
    return res.status(500).json({ error: 'Erro na compra do anúncio.' });
  }
}

app.post('/api/mural/:id/buy', authMiddleware, handleBuyMural);
app.post('/api/ads/:id/buy', authMiddleware, handleBuyMural);

// Recompra real pelo Tesouro
app.post('/api/treasury/buyback', authMiddleware, async (req, res) => {
  return res.status(403).json({ error: 'Recompra pelo Tesouro desativada.' });
  try {
    const itemId = String(req.body?.itemId || '').trim();
    const quantity = Math.max(1, Math.min(100, Math.floor(Number(req.body?.quantity) || 1)));
    const spec = TREASURY_BUYBACK_TABLE[itemId];
    if (!spec) {
      return res.status(400).json({ error: 'Item inválido para recompra pelo Tesouro.' });
    }

    const inflationRate = await getSettingNumber('inflation_rate', 0);
    const factor = Math.max(1, 1 + inflationRate / 100);
    const unitPrice = Math.max(1, Math.round(spec.basePrice * factor));
    const totalPrice = Math.round(unitPrice * quantity * 100) / 100;

    const tx = await db.transaction('write');
    try {
      const treasuryRes = await tx.execute({
        sql: 'SELECT id, username, balance FROM users WHERE username = ?',
        args: [TREASURY_USERNAME],
      });
      const treasury = treasuryRes.rows[0];
      if (!treasury || Number(treasury.balance) < totalPrice) {
        throw httpError(409, 'Tesouro sem liquidez suficiente para recompra no momento.');
      }

      const debitTreasury = await tx.execute({
        sql: 'UPDATE users SET balance = ROUND(balance - ?, 2) WHERE id = ? AND balance >= ?',
        args: [totalPrice, treasury.id, totalPrice],
      });
      if (debitTreasury.rowsAffected !== 1) {
        throw httpError(409, 'Liquidez do Tesouro indisponível.');
      }

      await tx.execute({
        sql: 'UPDATE users SET balance = ROUND(balance + ?, 2) WHERE id = ?',
        args: [totalPrice, req.user.id],
      });

      const txInfo = await tx.execute({
        sql: 'INSERT INTO transactions (sender, receiver, amount, type, description) VALUES (?, ?, ?, ?, ?)',
        args: [
          TREASURY_USERNAME,
          req.user.username,
          totalPrice,
          'treasury_buyback',
          `Recompra: ${quantity}x ${spec.name} (Dρ ${unitPrice}/un)`,
        ],
      });

      const updatedUser = await tx.execute({
        sql: 'SELECT balance FROM users WHERE id = ?',
        args: [req.user.id],
      });

      await tx.commit();

      return res.status(200).json({
        ok: true,
        item: spec.name,
        quantity,
        unit_price: unitPrice,
        total_price: totalPrice,
        balance: Number(updatedUser.rows[0].balance),
        transaction_id: Number(txInfo.lastInsertRowid),
        ...CURRENCY_META,
      });
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[POST /api/treasury/buyback]', err);
    return res.status(500).json({ error: 'Erro na recompra pelo Tesouro.' });
  }
});

async function executeTransfer(senderId, receiverUsername, amount, description) {
  const tx = await db.transaction('write');
  try {
    const senderRes = await tx.execute({
      sql: 'SELECT id, username, balance FROM users WHERE id = ?',
      args: [senderId],
    });
    const sender = senderRes.rows[0];
    if (!sender) throw httpError(404, 'Remetente não encontrado.');

    const receiverRes = await tx.execute({
      sql: 'SELECT id, username, balance FROM users WHERE LOWER(username) = LOWER(?)',
      args: [receiverUsername],
    });
    const receiver = receiverRes.rows[0];
    if (!receiver) throw httpError(404, 'Destinatário não encontrado.');

    if (Number(sender.id) === Number(receiver.id)) {
      throw httpError(400, 'Não é possível transferir para a própria conta.');
    }

    if (Number(sender.balance) < amount) {
      throw httpError(400, 'Saldo insuficiente em dracmas-reais (Dρ).');
    }

    const rawTaxRes = await tx.execute({
      sql: 'SELECT value FROM settings WHERE key = ?',
      args: ['tax_rate'],
    });
    const rawTaxRate = rawTaxRes.rows[0] ? Number(rawTaxRes.rows[0].value) : 5;
    const taxRate = Math.max(0, Math.min(50, Number.isFinite(rawTaxRate) ? rawTaxRate : 5));

    const isToTreasury = receiver.username === TREASURY_USERNAME;
    const taxAmount = isToTreasury ? 0 : Math.round(amount * (taxRate / 100) * 100) / 100;
    const netAmount = Math.round((amount - taxAmount) * 100) / 100;

    if (netAmount <= 0) {
      throw httpError(400, 'O valor da transferência deve ser maior que a taxa imperial.');
    }

    const debit = await tx.execute({
      sql: 'UPDATE users SET balance = ROUND(balance - ?, 2) WHERE id = ? AND balance >= ?',
      args: [amount, sender.id, amount],
    });
    if (debit.rowsAffected !== 1) {
      throw httpError(400, 'Saldo insuficiente em dracmas-reais (Dρ).');
    }

    await tx.execute({
      sql: 'UPDATE users SET balance = ROUND(balance + ?, 2) WHERE id = ?',
      args: [netAmount, receiver.id],
    });

    const taxNote = taxAmount > 0 ? `Taxa imperial (${taxRate}%): Dρ ${taxAmount.toFixed(2)}` : '';
    const finalDescription = [description, taxNote].filter(Boolean).join(' · ');

    const txInfo = await tx.execute({
      sql: 'INSERT INTO transactions (sender, receiver, amount, type, description) VALUES (?, ?, ?, ?, ?)',
      args: [sender.username, receiver.username, netAmount, 'transfer', finalDescription],
    });

    if (taxAmount > 0) {
      const treasuryRes = await tx.execute({
        sql: 'SELECT id, username FROM users WHERE username = ?',
        args: [TREASURY_USERNAME],
      });
      const treasury = treasuryRes.rows[0];
      if (treasury) {
        await tx.execute({
          sql: 'UPDATE users SET balance = ROUND(balance + ?, 2) WHERE id = ?',
          args: [taxAmount, treasury.id],
        });
        await tx.execute({
          sql: 'INSERT INTO transactions (sender, receiver, amount, type, description) VALUES (?, ?, ?, ?, ?)',
          args: [
            sender.username,
            treasury.username,
            taxAmount,
            'tax',
            `Imposto imperial (${taxRate}%) sobre transferência para ${receiver.username}`,
          ],
        });
      }
    }

    const updatedSenderRes = await tx.execute({
      sql: 'SELECT balance FROM users WHERE id = ?',
      args: [sender.id],
    });
    const transactionRes = await tx.execute({
      sql: 'SELECT id, sender, receiver, amount, type, description, created_at FROM transactions WHERE id = ?',
      args: [Number(txInfo.lastInsertRowid)],
    });

    await tx.commit();

    return {
      balance: Number(updatedSenderRes.rows[0].balance),
      tax_rate: taxRate,
      tax_amount: taxAmount,
      net_amount: netAmount,
      gross_amount: amount,
      transaction: transactionRes.rows[0],
    };
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

app.post('/api/transfer', authMiddleware, async (req, res) => {
  try {
    const receiver = String(req.body?.receiver || '').trim().replace(/^@(?![Tt]esouro)/, '');
    const amount = parseAmount(req.body?.amount);
    const description = String(req.body?.description || '').trim().slice(0, 160);

    if (!receiver) return res.status(400).json({ error: 'Informe o destinatário.' });
    if (!amount) return res.status(400).json({ error: 'Informe um valor positivo válido em Dρ.' });

    const result = await executeTransfer(req.user.id, receiver, amount, description);
    if (app.locals.push) {
      const dest = result.receiver || receiver;
      const val = Number(result.amount || amount).toFixed(2);
      console.log("[PUSH] Disparando transferência para:", dest, val);
      app.locals.push.enviarPushUsuario(dest, {
        title: "Transferência Recebida",
        body: `Você recebeu ${val} Dρ de ${req.user?.username || "alguém"}.`,
        url: "/menu.html"
      }).catch(e => console.error("[PUSH] Erro transferencia:", e.message));
    }
    return res.status(201).json({ ok: true, ...result, ...CURRENCY_META });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[POST /api/transfer]', err);
    return res.status(500).json({ error: 'Erro interno na transferência.' });
  }
});

app.get('/api/transactions', authMiddleware, async (req, res) => {
  try {
    const scope = req.query.scope === 'all' ? 'all' : 'me';
    const rawLimit = Number(req.query.limit);
    const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 50;

    const rows = scope === 'all'
      ? await queryAll(
          'SELECT id, sender, receiver, amount, type, description, created_at FROM transactions ORDER BY id DESC LIMIT ?',
          [limit]
        )
      : await queryAll(
          'SELECT id, sender, receiver, amount, type, description, created_at FROM transactions WHERE sender = ? OR receiver = ? ORDER BY id DESC LIMIT ?',
          [req.user.username, req.user.username, limit]
        );

    return res.json({
      registro: 'archeía-synallagón',
      scope,
      ...CURRENCY_META,
      transactions: rows.map((row) => ({
        ...row,
        id: Number(row.id),
        amount: Number(row.amount),
        protocolo: `AS-${row.id}`,
      })),
    });
  } catch (err) {
    console.error('[GET /api/transactions]', err);
    return res.status(500).json({ error: 'Erro ao consultar histórico.' });
  }
});

app.get('/api/properties', authMiddleware, async (req, res) => {
  try {
    const category = req.query.category ? String(req.query.category).toLowerCase() : '';
    let rows;
    if (category) {
      if (!VALID_CATEGORIES.has(category)) {
        return res.status(400).json({ error: 'Categoria inválida. Use casa, fazenda ou lote.' });
      }
      rows = await queryAll(
        'SELECT p.id, p.name, p.category, p.location, COALESCE(u.username, p.owner) AS owner, p.owner_id, p.price_or_rent, p.yield_or_detail, p.weekly_amount FROM properties p LEFT JOIN users u ON u.id = p.owner_id WHERE p.category = ? ORDER BY p.id ASC',
        [category]
      );
    } else {
      rows = await queryAll(
        'SELECT p.id, p.name, p.category, p.location, COALESCE(u.username, p.owner) AS owner, p.owner_id, p.price_or_rent, p.yield_or_detail, p.weekly_amount FROM properties p LEFT JOIN users u ON u.id = p.owner_id ORDER BY p.category ASC, p.id ASC'
      );
    }
    return res.json({ ...CURRENCY_META, properties: rows });
  } catch (err) {
    console.error('[GET /api/properties]', err);
    return res.status(500).json({ error: 'Erro ao listar propriedades.' });
  }
});

async function executePropertyPurchase(buyerId, propertyId) {
  const tx = await db.transaction('write');
  try {
    const buyerRes = await tx.execute({
      sql: 'SELECT id, username, balance FROM users WHERE id = ?',
      args: [buyerId],
    });
    const buyer = buyerRes.rows[0];
    if (!buyer) throw httpError(404, 'Usuário não encontrado.');

    const propRes = await tx.execute({
      sql: 'SELECT id, name, category, location, owner, price_or_rent, yield_or_detail, weekly_amount FROM properties WHERE id = ?',
      args: [propertyId],
    });
    const property = propRes.rows[0];
    if (!property) throw httpError(404, 'Propriedade não encontrada.');

    if (!AVAILABLE_OWNERS.has(property.owner)) {
      throw httpError(409, 'Esta propriedade já possui proprietário.');
    }

    const price = Number(property.price_or_rent);
    if (Number(buyer.balance) < price) {
      throw httpError(400, 'Saldo insuficiente em dracmas-reais (Dρ).');
    }

    const treasuryRes = await tx.execute({
      sql: 'SELECT id, username FROM users WHERE username = ?',
      args: [TREASURY_USERNAME],
    });
    const treasury = treasuryRes.rows[0];
    if (!treasury) throw httpError(500, 'Conta do Tesouro não encontrada.');

    const debit = await tx.execute({
      sql: 'UPDATE users SET balance = ROUND(balance - ?, 2) WHERE id = ? AND balance >= ?',
      args: [price, buyer.id, price],
    });
    if (debit.rowsAffected !== 1) throw httpError(400, 'Saldo insuficiente em dracmas-reais (Dρ).');

    const claim = await tx.execute({
      sql: 'UPDATE properties SET owner = ?, owner_id = ? WHERE id = ? AND owner = ?',
      args: [buyer.username, buyer.id, property.id, property.owner],
    });
    if (claim.rowsAffected !== 1) throw httpError(409, 'Propriedade não está mais disponível.');

    await tx.execute({
      sql: 'UPDATE users SET balance = ROUND(balance + ?, 2) WHERE id = ?',
      args: [price, treasury.id],
    });

    const txInfo = await tx.execute({
      sql: 'INSERT INTO transactions (sender, receiver, amount, type, description) VALUES (?, ?, ?, ?, ?)',
      args: [buyer.username, treasury.username, price, 'property_buy', `Aquisição: ${property.name} (${property.category})`],
    });

    const updatedBuyerRes = await tx.execute({
      sql: 'SELECT balance FROM users WHERE id = ?',
      args: [buyer.id],
    });
    const updatedPropRes = await tx.execute({
      sql: 'SELECT id, name, category, location, owner, price_or_rent, yield_or_detail, weekly_amount FROM properties WHERE id = ?',
      args: [property.id],
    });
    const transactionRes = await tx.execute({
      sql: 'SELECT id, sender, receiver, amount, type, description, created_at FROM transactions WHERE id = ?',
      args: [Number(txInfo.lastInsertRowid)],
    });

    await tx.commit();

    return {
      balance: Number(updatedBuyerRes.rows[0].balance),
      property: updatedPropRes.rows[0],
      transaction: transactionRes.rows[0],
    };
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

app.post('/api/properties/buy', authMiddleware, async (req, res) => {
  try {
    const propertyId = String(req.body?.propertyId || '').trim();
    if (!propertyId) return res.status(400).json({ error: 'Informe propertyId.' });

    const result = await executePropertyPurchase(req.user.id, propertyId);
    return res.status(200).json({
      ok: true,
      balance: result.balance,
      property: result.property,
      transaction: result.transaction,
      ...CURRENCY_META,
    });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[POST /api/properties/buy]', err);
    return res.status(500).json({ error: 'Erro interno na aquisição.' });
  }
});

// ==================== CICLOS RECORRENTES SEMANAIS ====================

async function runWeeklyEconomyCycle(forcedCycleKey = null) {
  const cycleKey = forcedCycleKey || getCurrentCycleKey();
  const tx = await db.transaction('write');
  try {
    const existing = await tx.execute({
      sql: 'SELECT cycle_key, ran_at, farm_payouts, house_charges, total_distributed, total_collected FROM economy_cycles WHERE cycle_key = ?',
      args: [cycleKey],
    });
    if (existing.rows[0]) {
      await tx.commit();
      return { already_ran: true, cycle: existing.rows[0] };
    }

    const treasuryRes = await tx.execute({
      sql: 'SELECT id, username, balance FROM users WHERE username = ?',
      args: [TREASURY_USERNAME],
    });
    const treasury = treasuryRes.rows[0];
    if (!treasury) throw httpError(500, 'Conta do Tesouro não encontrada.');

    const propsRes = await tx.execute({
      sql: 'SELECT id, name, category, owner, price_or_rent, weekly_amount FROM properties',
      args: [],
    });

    let farmPayouts = 0;
    let houseCharges = 0;
    let totalDistributed = 0;
    let totalCollected = 0;

    for (const prop of propsRes.rows) {
      if (AVAILABLE_OWNERS.has(prop.owner)) continue;

      const ownerRes = await tx.execute({
        sql: 'SELECT id, username, balance FROM users WHERE LOWER(username) = LOWER(?)',
        args: [prop.owner],
      });
      const owner = ownerRes.rows[0];
      if (!owner) continue;

      if (false && prop.category === 'fazenda') { // Desativado: lucro agora vem apenas da colheita web
        const payout = Number(prop.weekly_amount) || 180;
        await tx.execute({
          sql: 'UPDATE users SET balance = ROUND(balance - ?, 2) WHERE id = ?',
          args: [payout, treasury.id],
        });
        await tx.execute({
          sql: 'UPDATE users SET balance = ROUND(balance + ?, 2) WHERE id = ?',
          args: [payout, owner.id],
        });
        await tx.execute({
          sql: 'INSERT INTO transactions (sender, receiver, amount, type, description) VALUES (?, ?, ?, ?, ?)',
          args: [TREASURY_USERNAME, owner.username, payout, 'farm_yield', `Rendimento semanal (${cycleKey}): ${prop.name}`],
        });
        farmPayouts += 1;
        totalDistributed = Math.round((totalDistributed + payout) * 100) / 100;
      }

      if (prop.category === 'casa') {
        const rent = Number(prop.weekly_amount) || Number(prop.price_or_rent) || 90;
        const charge = Math.min(Number(owner.balance) || 0, rent);
        if (charge > 0) {
          await tx.execute({
            sql: 'UPDATE users SET balance = ROUND(balance - ?, 2) WHERE id = ?',
            args: [charge, owner.id],
          });
          await tx.execute({
            sql: 'UPDATE users SET balance = ROUND(balance + ?, 2) WHERE id = ?',
            args: [charge, treasury.id],
          });
          await tx.execute({
            sql: 'INSERT INTO transactions (sender, receiver, amount, type, description) VALUES (?, ?, ?, ?, ?)',
            args: [owner.username, TREASURY_USERNAME, charge, 'house_rent', `Aluguel/manutenção semanal (${cycleKey}): ${prop.name}`],
          });
          houseCharges += 1;
          totalCollected = Math.round((totalCollected + charge) * 100) / 100;
        }
      }
    }

    await tx.execute({
      sql: `INSERT INTO economy_cycles (cycle_key, farm_payouts, house_charges, total_distributed, total_collected)
            VALUES (?, ?, ?, ?, ?)`,
      args: [cycleKey, farmPayouts, houseCharges, totalDistributed, totalCollected],
    });

    await tx.commit();
    return {
      already_ran: false,
      cycle: {
        cycle_key: cycleKey,
        farm_payouts: farmPayouts,
        house_charges: houseCharges,
        total_distributed: totalDistributed,
        total_collected: totalCollected,
      },
    };
  } catch (err) {
    await tx.rollback();
    throw err;
  }
}

// ==================== ROTAS ADMIN ====================

app.post('/api/admin/cycles/run', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const cycleKey = req.body?.cycle_key ? String(req.body.cycle_key).trim() : null;
    const result = await runWeeklyEconomyCycle(cycleKey);
    return res.json({ ok: true, ...result, ...CURRENCY_META });
  } catch (err) {
    console.error('[POST /api/admin/cycles/run]', err);
    return res.status(500).json({ error: 'Erro ao executar ciclo semanal.' });
  }
});

app.post('/api/admin/mint', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const targetUsername = String(req.body?.username || '').trim().replace(/^@(?![Tt]esouro)/, '');
    const amount = parseAmount(req.body?.amount);
    const description = String(req.body?.description || '').trim().slice(0, 160) || 'Emissão oficial do Tesouro Imperial';

    if (!targetUsername) return res.status(400).json({ error: 'Informe o nome do guerreiro.' });
    if (!amount) return res.status(400).json({ error: 'Informe um valor positivo válido em Dρ.' });

    const tx = await db.transaction('write');
    try {
      const targetRes = await tx.execute({
        sql: 'SELECT id, username, balance, role FROM users WHERE LOWER(username) = LOWER(?)',
        args: [targetUsername],
      });
      const target = targetRes.rows[0];
      if (!target) throw httpError(404, `Guerreiro "${targetUsername}" não encontrado.`);

      await tx.execute({
        sql: 'UPDATE users SET balance = ROUND(balance + ?, 2) WHERE id = ?',
        args: [amount, target.id],
      });
      const txInfo = await tx.execute({
        sql: 'INSERT INTO transactions (sender, receiver, amount, type, description) VALUES (?, ?, ?, ?, ?)',
        args: ['Casa da Moeda (Admin)', target.username, amount, 'mint', description],
      });

      const updatedRes = await tx.execute({
        sql: 'SELECT id, username, balance, role FROM users WHERE id = ?',
        args: [target.id],
      });
      const txRowRes = await tx.execute({
        sql: 'SELECT id, sender, receiver, amount, type, description, created_at FROM transactions WHERE id = ?',
        args: [Number(txInfo.lastInsertRowid)],
      });

      await tx.commit();
      const txRow = txRowRes.rows[0];
      return res.status(201).json({
        ok: true,
        user: publicUser(updatedRes.rows[0]),
        transaction: { ...txRow, id: Number(txRow.id), amount: Number(txRow.amount), protocolo: `AS-${txRow.id}` },
        ...CURRENCY_META,
      });
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[POST /api/admin/mint]', err);
    return res.status(500).json({ error: 'Erro ao imprimir dracmas-reais.' });
  }
});

app.post('/api/admin/burn', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const targetUsername = String(req.body?.username || '').trim().replace(/^@(?![Tt]esouro)/, '');
    const amount = parseAmount(req.body?.amount);
    const description = String(req.body?.description || '').trim().slice(0, 160) || 'Retirada administrativa do Tesouro Imperial';

    if (!targetUsername) return res.status(400).json({ error: 'Informe o nome do guerreiro.' });
    if (!amount) return res.status(400).json({ error: 'Informe um valor positivo válido em Dρ.' });

    const tx = await db.transaction('write');
    try {
      const targetRes = await tx.execute({
        sql: 'SELECT id, username, balance, role FROM users WHERE LOWER(username) = LOWER(?)',
        args: [targetUsername],
      });
      const target = targetRes.rows[0];
      if (!target) throw httpError(404, `Guerreiro "${targetUsername}" não encontrado.`);
      if (Number(target.balance) < amount) {
        throw httpError(400, `Saldo insuficiente na conta de "${target.username}" (atual: Dρ ${Number(target.balance).toFixed(2)}).`);
      }

      const debit = await tx.execute({
        sql: 'UPDATE users SET balance = ROUND(balance - ?, 2) WHERE id = ? AND balance >= ?',
        args: [amount, target.id, amount],
      });
      if (debit.rowsAffected !== 1) throw httpError(400, 'Não foi possível debitar o valor informado.');

      const txInfo = await tx.execute({
        sql: 'INSERT INTO transactions (sender, receiver, amount, type, description) VALUES (?, ?, ?, ?, ?)',
        args: [target.username, 'Casa da Moeda (Admin)', amount, 'burn', description],
      });

      const updatedRes = await tx.execute({
        sql: 'SELECT id, username, balance, role FROM users WHERE id = ?',
        args: [target.id],
      });
      const txRowRes = await tx.execute({
        sql: 'SELECT id, sender, receiver, amount, type, description, created_at FROM transactions WHERE id = ?',
        args: [Number(txInfo.lastInsertRowid)],
      });

      await tx.commit();
      const txRow = txRowRes.rows[0];
      return res.status(200).json({
        ok: true,
        user: publicUser(updatedRes.rows[0]),
        transaction: { ...txRow, id: Number(txRow.id), amount: Number(txRow.amount), protocolo: `AS-${txRow.id}` },
        ...CURRENCY_META,
      });
    } catch (err) {
      await tx.rollback();
      throw err;
    }
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[POST /api/admin/burn]', err);
    return res.status(500).json({ error: 'Erro ao retirar dracmas-reais.' });
  }
});

app.put('/api/admin/settings', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const taxRate = Number(req.body?.tax_rate);
    const inflationRate = Number(req.body?.inflation_rate);

    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 50) {
      return res.status(400).json({ error: 'Imposto (tax_rate) deve estar entre 0% e 50%.' });
    }
    if (!Number.isFinite(inflationRate) || inflationRate < -50 || inflationRate > 500) {
      return res.status(400).json({ error: 'Inflação (inflation_rate) deve estar entre -50% e 500%.' });
    }

    await db.batch([
      {
        sql: 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        args: ['tax_rate', String(Math.round(taxRate * 100) / 100)],
      },
      {
        sql: 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        args: ['inflation_rate', String(Math.round(inflationRate * 100) / 100)],
      },
    ], 'write');

    const settings = await getSettingsMap();
    return res.json({ ok: true, ...settings, ...CURRENCY_META });
  } catch (err) {
    console.error('[PUT /api/admin/settings]', err);
    return res.status(500).json({ error: 'Erro ao atualizar configurações.' });
  }
});

app.post('/api/admin/news', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const title = String(req.body?.title || '').trim();
    const summary = String(req.body?.summary || '').trim();
    const content = String(req.body?.content || '').trim();
    const imageUrl = sanitizeImageUrl(req.body?.image_url);

    if (title.length < 3 || title.length > 140) return res.status(400).json({ error: 'Título deve ter entre 3 e 140 caracteres.' });
    if (summary.length < 5 || summary.length > 320) return res.status(400).json({ error: 'Resumo deve ter entre 5 e 320 caracteres.' });
    if (content.length < 10) return res.status(400).json({ error: 'Texto completo deve ter ao menos 10 caracteres.' });

    const info = await execute(
      'INSERT INTO news (title, summary, content, image_url, author) VALUES (?, ?, ?, ?, ?)',
      [title, summary, content, imageUrl, req.user.username]
    );
    if (app.locals.push) {
      const titulo = req.body?.title || "Nova notícia publicada!";
      app.locals.push.enviarPushTodos({
        title: "Nova Notícia no Império",
        body: titulo,
        url: "/menu.html"
      }).catch(() => {});
    }
    const article = await queryOne(
      'SELECT id, title, summary, content, image_url, author, created_at FROM news WHERE id = ?',
      [Number(info.lastInsertRowid)]
    );
    return res.status(201).json({ ok: true, article });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    console.error('[POST /api/admin/news]', err);
    return res.status(500).json({ error: 'Erro ao publicar notícia.' });
  }
});

app.delete('/api/admin/news/:id', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });
    const info = await execute('DELETE FROM news WHERE id = ?', [id]);
    if (info.rowsAffected === 0) return res.status(404).json({ error: 'Notícia não encontrada.' });
    return res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/admin/news/:id]', err);
    return res.status(500).json({ error: 'Erro ao apagar notícia.' });
  }
});

app.post('/api/admin/shop', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const description = String(req.body?.description || '').trim().slice(0, 300);
    const price = parseAmount(req.body?.price);
    const category = String(req.body?.category || 'Geral').trim().slice(0, 60) || 'Geral';
    const rawStock = Number(req.body?.stock);
    const stock = Number.isInteger(rawStock) && rawStock >= 0 ? rawStock : 0;
    const imageUrl = sanitizeImageUrl(req.body?.image_url);

    if (name.length < 2 || name.length > 100) return res.status(400).json({ error: 'Nome do item deve ter entre 2 e 100 caracteres.' });
    if (!price) return res.status(400).json({ error: 'Preço deve ser um valor positivo em Dρ.' });

    const info = await execute(
      'INSERT INTO shop_items (name, description, price, category, stock, image_url) VALUES (?, ?, ?, ?, ?, ?)',
      [name, description, price, category, stock, imageUrl]
    );
    const item = await queryOne(
      'SELECT id, name, description, price, category, stock, image_url, created_at FROM shop_items WHERE id = ?',
      [Number(info.lastInsertRowid)]
    );
    return res.status(201).json({ ok: true, item });
  } catch (err) {
    console.error('[POST /api/admin/shop]', err);
    return res.status(500).json({ error: 'Erro ao criar item na loja.' });
  }
});

app.delete('/api/admin/shop/:id', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });
    const info = await execute('DELETE FROM shop_items WHERE id = ?', [id]);
    if (info.rowsAffected === 0) return res.status(404).json({ error: 'Item não encontrado.' });
    return res.json({ ok: true });
  } catch (err) {
    console.error('[DELETE /api/admin/shop/:id]', err);
    return res.status(500).json({ error: 'Erro ao remover item da loja.' });
  }
});

app.put('/api/admin/transactions/:id', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID de transação inválido.' });

    const existing = await queryOne(
      'SELECT id, sender, receiver, amount, type, description, created_at FROM transactions WHERE id = ?',
      [id]
    );
    if (!existing) return res.status(404).json({ error: 'Registro não encontrado.' });

    const nextDescription = req.body?.description !== undefined
      ? String(req.body.description).trim().slice(0, 240)
      : existing.description;
    const nextType = req.body?.type !== undefined
      ? String(req.body.type).trim().slice(0, 40) || existing.type
      : existing.type;
    let nextAmount = Number(existing.amount);
    if (req.body?.amount !== undefined) {
      const parsed = parseAmount(req.body.amount);
      if (!parsed) return res.status(400).json({ error: 'Valor inválido para o registro.' });
      nextAmount = parsed;
    }

    await execute(
      'UPDATE transactions SET description = ?, amount = ?, type = ? WHERE id = ?',
      [nextDescription, nextAmount, nextType, id]
    );
    const updated = await queryOne(
      'SELECT id, sender, receiver, amount, type, description, created_at FROM transactions WHERE id = ?',
      [id]
    );

    return res.json({
      ok: true,
      transaction: { ...updated, id: Number(updated.id), amount: Number(updated.amount), protocolo: `AS-${updated.id}` },
    });
  } catch (err) {
    console.error('[PUT /api/admin/transactions/:id]', err);
    return res.status(500).json({ error: 'Erro ao atualizar registro.' });
  }
});

app.use(express.static(require("path").join(__dirname, "../public")));
app.use("/api/fazenda", require("./fazenda-routes")(db));
app.use("/api/mina", require("./mina-routes")(db));
app.use("/api/inbox", require("./inbox-routes")(db));
const pushModulo = require("./push-routes")(db);
app.locals.push = pushModulo;
app.use("/api/push", pushModulo.router);


// === DISCORD OAUTH2 + SALDO AO VIVO ===
(function setupDiscordOAuth() {
  async function ensureDiscordColumn() {
    try {
      await db.execute("ALTER TABLE users ADD COLUMN discord_id TEXT");
      console.log("Coluna discord_id criada no Turso!");
    } catch (err) {
      if (!/duplicate column/i.test(err.message || "")) {
        console.error("Erro ao verificar coluna discord_id:", err.message);
      }
    }
  }
  ensureDiscordColumn();

  // Bloqueia cadastro manual antigo
  app.post(["/api/register", "/register", "/api/signup", "/signup", "/api/cadastro", "/cadastro"], (req, res) => {
    return res.status(403).json({ error: "Cadastro manual desativado. Entre com o Discord." });
  });

  app.get("/auth/discord", (req, res) => {
    const params = new URLSearchParams({
      client_id: process.env.DISCORD_CLIENT_ID,
      redirect_uri: process.env.DISCORD_REDIRECT_URI,
      response_type: "code",
      scope: "identify",
    });
    res.redirect(`https://discord.com/api/oauth2/authorize?${params.toString()}`);
  });

  app.get("/auth/discord/callback", async (req, res) => {
    const { code } = req.query;
    const frontendUrl = process.env.FRONTEND_URL || "https://tesouro-espartano.github.io";
    if (!code) return res.redirect(`${frontendUrl}/index.html?erro=discord_sem_codigo`);

    try {
      const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: process.env.DISCORD_CLIENT_ID,
          client_secret: process.env.DISCORD_CLIENT_SECRET,
          grant_type: "authorization_code",
          code,
          redirect_uri: process.env.DISCORD_REDIRECT_URI,
        }),
      });
      const tokenData = await tokenRes.json();
      if (!tokenData.access_token) {
        return res.redirect(`${frontendUrl}/index.html?erro=discord_token`);
      }

      const userRes = await fetch("https://discord.com/api/users/@me", {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });
      const discordUser = await userRes.json();
      const discordId = String(discordUser.id);
      const displayName = discordUser.global_name || discordUser.username || `Cidadao_${discordId.slice(-4)}`;

      let result = await db.execute({
        sql: "SELECT id, username, balance, role, discord_id FROM users WHERE discord_id = ? LIMIT 1",
        args: [discordId],
      });

      let user = result.rows[0];

      if (!user) {
        await db.execute({
          sql: "INSERT INTO users (username, password_hash, balance, role, discord_id) VALUES (?, ?, 0, 'cidadao', ?)",
          args: [displayName, `discord:${discordId}`, discordId],
        });
        result = await db.execute({
          sql: "SELECT id, username, balance, role, discord_id FROM users WHERE discord_id = ? LIMIT 1",
          args: [discordId],
        });
        user = result.rows[0];
      } else if (user.username !== displayName) {
        await db.execute({
          sql: "UPDATE users SET username = ? WHERE discord_id = ?",
          args: [displayName, discordId],
        });
        user.username = displayName;
      }

      const payload = encodeURIComponent(JSON.stringify({
        id: user.id,
        discord_id: user.discord_id,
        username: user.username,
        balance: user.balance,
        role: user.role,
        token: signToken(publicUser(user)),
        avatar: discordUser.avatar || null,
      }));
      res.redirect(`${frontendUrl}/menu.html#auth=${payload}`);
    } catch (err) {
      console.error("Erro no OAuth Discord:", err);
      res.redirect(`${frontendUrl}/index.html?erro=discord_falha`);
    }
  });

  app.get("/api/saldo/:discordId", async (req, res) => {
    try {
      const result = await db.execute({
        sql: "SELECT id, username, balance, role FROM users WHERE discord_id = ? LIMIT 1",
        args: [String(req.params.discordId)],
      });
      if (!result.rows[0]) return res.status(404).json({ error: "Conta não encontrada" });
      res.json(result.rows[0]);
    } catch (err) {
      res.status(500).json({ error: "Erro ao consultar saldo" });
    }
  });
})();

app.use((_req, res) => {
  res.status(404).json({ error: 'Rota não encontrada.' });
});

app.use((err, _req, res, _next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'JSON inválido na requisição.' });
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload muito grande (reduza o tamanho da imagem).' });
  }
  console.error('[Erro não tratado]', err);
  return res.status(500).json({ error: 'Erro interno do servidor.' });
});

let server;
let cycleTimer;

initDb()
  .then(() => {
    server = 




// === DISCORD OAUTH2 + SALDO AO VIVO ===
(function setupDiscordOAuth() {
  async function ensureDiscordColumn() {
    try {
      await db.execute("ALTER TABLE users ADD COLUMN discord_id TEXT");
      console.log("Coluna discord_id criada no Turso!");
    } catch (err) {
      if (!/duplicate column/i.test(err.message || "")) {
        console.error("Erro ao verificar coluna discord_id:", err.message);
      }
    }
  }
  ensureDiscordColumn();

  app.get("/auth/discord", (req, res) => {
    const params = new URLSearchParams({
      client_id: process.env.DISCORD_CLIENT_ID,
      redirect_uri: process.env.DISCORD_REDIRECT_URI,
      response_type: "code",
      scope: "identify",
    });
    res.redirect(`https://discord.com/api/oauth2/authorize?${params.toString()}`);
  });

  app.get("/auth/discord/callback", async (req, res) => {
    const { code } = req.query;
    const frontendUrl = process.env.FRONTEND_URL || "https://tesouro-espartano.bz124413.workers.dev";
    if (!code) return res.redirect(`${frontendUrl}/index.html?erro=discord_sem_codigo`);

    try {
      const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: process.env.DISCORD_CLIENT_ID,
          client_secret: process.env.DISCORD_CLIENT_SECRET,
          grant_type: "authorization_code",
          code,
          redirect_uri: process.env.DISCORD_REDIRECT_URI,
        }),
      });
      const tokenData = await tokenRes.json();
      if (!tokenData.access_token) {
        return res.redirect(`${frontendUrl}/index.html?erro=discord_token`);
      }

      const userRes = await fetch("https://discord.com/api/users/@me", {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });
      const discordUser = await userRes.json();
      const discordId = String(discordUser.id);
      const displayName = discordUser.global_name || discordUser.username || `Cidadao_${discordId.slice(-4)}`;

      let result = await db.execute({
        sql: "SELECT id, username, balance, role, discord_id FROM users WHERE discord_id = ? LIMIT 1",
        args: [discordId],
      });

      let user = result.rows[0];

      if (!user) {
        await db.execute({
          sql: "INSERT INTO users (username, password_hash, balance, role, discord_id) VALUES (?, ?, 0, 'cidadao', ?)",
          args: [displayName, `discord:${discordId}`, discordId],
        });
        result = await db.execute({
          sql: "SELECT id, username, balance, role, discord_id FROM users WHERE discord_id = ? LIMIT 1",
          args: [discordId],
        });
        user = result.rows[0];
      } else if (user.username !== displayName) {
        await db.execute({
          sql: "UPDATE users SET username = ? WHERE discord_id = ?",
          args: [displayName, discordId],
        });
        user.username = displayName;
      }

      const payload = encodeURIComponent(JSON.stringify({
        id: user.id,
        discord_id: user.discord_id,
        username: user.username,
        balance: user.balance,
        role: user.role,
        token: signToken(publicUser(user)),
        avatar: discordUser.avatar || null,
      }));
      res.redirect(`${frontendUrl}/menu.html#auth=${payload}`);
    } catch (err) {
      console.error("Erro no OAuth Discord:", err);
      res.redirect(`${frontendUrl}/index.html?erro=discord_falha`);
    }
  });

  app.get("/api/saldo/:discordId", async (req, res) => {
    try {
      const result = await db.execute({
        sql: "SELECT id, username, balance, role FROM users WHERE discord_id = ? LIMIT 1",
        args: [String(req.params.discordId)],
      });
      if (!result.rows[0]) return res.status(404).json({ error: "Conta não encontrada" });
      res.json(result.rows[0]);
    } catch (err) {
      res.status(500).json({ error: "Erro ao consultar saldo" });
    }
  });
})();

app.listen(PORT, () => {
      console.log(`[TME API] Servidor rodando em http://localhost:${PORT}`);
    });

    runWeeklyEconomyCycle().catch((e) => console.error('[CYCLE INIT]', e));
    cycleTimer = setInterval(() => {
      runWeeklyEconomyCycle().catch((e) => console.error('[CYCLE TICK]', e));
    }, 6 * 60 * 60 * 1000);
  })
  .catch((err) => {
    console.error('[TME API] Falha ao inicializar banco de dados Turso:', err);
    process.exit(1);
  });

function shutdown() {
  if (cycleTimer) clearInterval(cycleTimer);
  if (server) {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  } else {
    db.close();
    process.exit(0);
  }
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);