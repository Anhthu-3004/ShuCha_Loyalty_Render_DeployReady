const express = require("express");
const path = require("path");
const { Pool } = require("pg");
const QRCode = require("qrcode");

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "100kb" }));

const PORT = Number(process.env.PORT || 3000);
const DATABASE_URL = process.env.DATABASE_URL;
const STAFF_PASSWORD = process.env.STAFF_PASSWORD;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || STAFF_PASSWORD;

if (!DATABASE_URL) {
  console.error("Missing DATABASE_URL. Add a Render PostgreSQL database and bind DATABASE_URL.");
  process.exit(1);
}
if (!STAFF_PASSWORD) {
  console.error("Missing STAFF_PASSWORD environment variable.");
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS customers (
      phone VARCHAR(15) PRIMARY KEY,
      name TEXT NOT NULL DEFAULT 'Khách ShūChá',
      points INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id BIGSERIAL PRIMARY KEY,
      phone VARCHAR(15) NOT NULL REFERENCES customers(phone) ON DELETE CASCADE,
      order_code VARCHAR(32) NOT NULL UNIQUE,
      type VARCHAR(16) NOT NULL CHECK (type IN ('earn','redeem')),
      item_name TEXT NOT NULL,
      amount INTEGER NOT NULL DEFAULT 0,
      points INTEGER NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_transactions_phone_created
      ON transactions(phone, created_at DESC);

    CREATE TABLE IF NOT EXISTS rewards (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      cost INTEGER NOT NULL CHECK (cost > 0),
      active BOOLEAN NOT NULL DEFAULT TRUE
    );
  `);

  const count = await pool.query("SELECT COUNT(*)::int AS n FROM customers");
  if (count.rows[0].n === 0) {
    await pool.query(
      "INSERT INTO customers(phone, name, points) VALUES($1,$2,$3)",
      ["0900000000", "Anh Thư", 125]
    );
    await pool.query(`
      INSERT INTO transactions(phone, order_code, type, item_name, amount, points, created_at)
      VALUES
        ('0900000000','SHU02581','earn','Đơn hàng',68000,6,'2026-08-19T10:32:00+07'),
        ('0900000000','SHU02543','earn','Đơn hàng',42000,4,'2026-08-17T14:16:00+07'),
        ('0900000000','SHU02511','earn','Đơn hàng',55000,5,'2026-08-15T09:41:00+07'),
        ('0900000000','SHUREWARD1','redeem','Topping miễn phí',0,-50,'2026-08-12T12:00:00+07')
      ON CONFLICT DO NOTHING
    `);
  }

  const rewards = await pool.query("SELECT COUNT(*)::int AS n FROM rewards");
  if (rewards.rows[0].n === 0) {
    await pool.query(`
      INSERT INTO rewards(name,cost) VALUES
      ('1 ly ShūChá',100),
      ('Topping miễn phí',50),
      ('Voucher 10.000đ',30)
    `);
  }
}

function validPhone(phone) {
  return /^0\d{9,10}$/.test(String(phone || ""));
}

function staffAuth(req, res, admin = false) {
  const supplied = req.get("x-staff-password");
  const expected = admin ? ADMIN_PASSWORD : STAFF_PASSWORD;
  if (!supplied || supplied !== expected) {
    res.status(401).json({ error: "Sai hoặc thiếu mật khẩu nhân viên." });
    return false;
  }
  return true;
}

function orderCode() {
  return "SHU" + Date.now().toString(36).toUpperCase().slice(-8);
}

app.get("/healthz", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
});

app.get("/api/customer", async (req, res) => {
  const phone = String(req.query.phone || "");
  if (!validPhone(phone)) return res.status(400).json({ error: "Số điện thoại không hợp lệ." });

  const customer = await pool.query(
    "SELECT phone,name,points FROM customers WHERE phone=$1", [phone]
  );
  if (!customer.rowCount) {
    await pool.query("INSERT INTO customers(phone) VALUES($1)", [phone]);
    customer.rows = [{ phone, name: "Khách ShūChá", points: 0 }];
  }

  const history = await pool.query(`
    SELECT order_code AS order, type, item_name, amount, points,
           TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','DD/MM/YYYY') AS date,
           TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','HH24:MI') AS time
    FROM transactions
    WHERE phone=$1
    ORDER BY created_at DESC, id DESC
    LIMIT 100
  `, [phone]);

  res.json({ ...customer.rows[0], history: history.rows });
});

app.get("/api/rewards", async (_req, res) => {
  const r = await pool.query("SELECT id,name,cost FROM rewards WHERE active=true ORDER BY cost");
  res.json(r.rows);
});

app.post("/api/order", async (req, res) => {
  if (!staffAuth(req, res)) return;
  const phone = String(req.body.phone || "");
  const amount = Number(req.body.amount);
  const name = String(req.body.name || "Khách ShūChá").slice(0, 80);

  if (!validPhone(phone) || !Number.isInteger(amount) || amount < 10000) {
    return res.status(400).json({ error: "Số điện thoại hoặc số tiền không hợp lệ." });
  }

  const points = Math.floor(amount / 10000);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO customers(phone,name) VALUES($1,$2) ON CONFLICT(phone) DO UPDATE SET name=EXCLUDED.name",
      [phone, name || "Khách ShūChá"]
    );
    const code = orderCode();
    await client.query(
      "UPDATE customers SET points=points+$1 WHERE phone=$2", [points, phone]
    );
    await client.query(
      `INSERT INTO transactions(phone,order_code,type,item_name,amount,points)
       VALUES($1,$2,'earn','Đơn hàng',$3,$4)`,
      [phone, code, amount, points]
    );
    const c = await client.query("SELECT points FROM customers WHERE phone=$1", [phone]);
    await client.query("COMMIT");
    res.json({ ok: true, order: code, points, balance: c.rows[0].points });
  } catch (e) {
    await client.query("ROLLBACK");
    res.status(500).json({ error: "Không thể cộng điểm." });
  } finally {
    client.release();
  }
});

app.post("/api/redeem", async (req, res) => {
  const phone = String(req.body.phone || "");
  const rewardId = Number(req.body.rewardId);
  if (!validPhone(phone) || !Number.isInteger(rewardId)) {
    return res.status(400).json({ error: "Thông tin đổi quà không hợp lệ." });
  }

  const reward = await pool.query(
    "SELECT id,name,cost FROM rewards WHERE id=$1 AND active=true", [rewardId]
  );
  if (!reward.rowCount) return res.status(404).json({ error: "Không tìm thấy phần thưởng." });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const c = await client.query(
      "SELECT points FROM customers WHERE phone=$1 FOR UPDATE", [phone]
    );
    if (!c.rowCount) {
      await client.query("ROLLBACK");
      return res.status(404).json({ error: "Không tìm thấy khách hàng." });
    }
    if (c.rows[0].points < reward.rows[0].cost) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error: "Không đủ điểm." });
    }

    const code = "REWARD" + Date.now().toString(36).toUpperCase();
    await client.query(
      "UPDATE customers SET points=points-$1 WHERE phone=$2",
      [reward.rows[0].cost, phone]
    );
    await client.query(
      `INSERT INTO transactions(phone,order_code,type,item_name,amount,points)
       VALUES($1,$2,'redeem',$3,0,$4)`,
      [phone, code, reward.rows[0].name, -reward.rows[0].cost]
    );
    const balance = await client.query("SELECT points FROM customers WHERE phone=$1", [phone]);
    await client.query("COMMIT");
    res.json({ ok: true, balance: balance.rows[0].points, reward: reward.rows[0].name });
  } catch {
    await client.query("ROLLBACK");
    res.status(500).json({ error: "Không thể đổi quà." });
  } finally {
    client.release();
  }
});

app.get("/api/stats", async (req, res) => {
  if (!staffAuth(req, res, true)) return;
  const q = await pool.query(`
    SELECT
      (SELECT COUNT(*) FROM customers)::int AS customers,
      (SELECT COUNT(*) FROM transactions WHERE type='earn')::int AS orders,
      COALESCE((SELECT SUM(points) FROM transactions WHERE type='earn'),0)::int AS earned,
      COALESCE(-(SELECT SUM(points) FROM transactions WHERE type='redeem'),0)::int AS used
  `);
  res.json(q.rows[0]);
});

app.get("/api/admin/customers", async (req, res) => {
  if (!staffAuth(req, res, true)) return;
  const q = await pool.query(`
    SELECT phone,name,points,
           TO_CHAR(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh','DD/MM/YYYY') AS joined
    FROM customers ORDER BY created_at DESC
  `);
  res.json(q.rows);
});

app.post("/api/admin/reward", async (req, res) => {
  if (!staffAuth(req, res, true)) return;
  const name = String(req.body.name || "").trim().slice(0, 100);
  const cost = Number(req.body.cost);
  if (!name || !Number.isInteger(cost) || cost <= 0) {
    return res.status(400).json({ error: "Tên hoặc số điểm không hợp lệ." });
  }
  const r = await pool.query(
    "INSERT INTO rewards(name,cost) VALUES($1,$2) RETURNING id,name,cost",
    [name, cost]
  );
  res.json(r.rows[0]);
});

app.get("/qr.png", async (req, res) => {
  try {
    const base = `${req.protocol}://${req.get("host")}/`;
    const png = await QRCode.toBuffer(base, { width: 600, margin: 2 });
    res.set("Content-Type", "image/png");
    res.send(png);
  } catch {
    res.status(500).end();
  }
});

app.use(express.static(path.join(__dirname, "public")));
app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

initDb()
  .then(() => {
    app.listen(PORT, () => console.log(`ShūChá Loyalty listening on port ${PORT}`));
  })
  .catch((err) => {
    console.error("Database initialization failed:", err);
    process.exit(1);
  });
