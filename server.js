const express = require('express');
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static('public'));

// Khởi tạo SQLite Database
const db = new DatabaseSync('crm.db');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT DEFAULT 'Sales'
);
  CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    company TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    stage TEXT DEFAULT 'Lead',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    priority TEXT DEFAULT 'Medium',
    status TEXT DEFAULT 'Open',
    note TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
  );
`);

// Seed dữ liệu mẫu nếu DB trống
const count = db.prepare('SELECT COUNT(*) as total FROM customers').get().total;
if (count === 0) {
    const insertCust = db.prepare('INSERT INTO customers (name, company, email, phone, stage) VALUES (?, ?, ?, ?, ?)');
    insertCust.run('Nguyễn Minh Anh', 'TechViet Corp', 'anh.nm@techviet.vn', '0901234567', 'Customer');
    insertCust.run('Trần Hoàng Nam', 'Sài Gòn Logistics', 'nam.th@sglogistics.vn', '0912345678', 'Prospect');
    insertCust.run('Lê Thu Hà', 'CloudBase VN', 'ha.lt@cloudbase.io', '0987654321', 'Lead');

    const insertTicket = db.prepare('INSERT INTO tickets (customer_id, title, priority, status, note) VALUES (?, ?, ?, ?, ?)');
    insertTicket.run(1, 'Lỗi không đồng bộ được danh bạ Groupware', 'High', 'Open', 'Khách báo lỗi khi import file CSV > 500 dòng');
    insertTicket.run(2, 'Yêu cầu báo giá gói CRM 50 users', 'Medium', 'InProgress', 'Đã gửi bảng giá qua email, chờ phản hồi');
    insertTicket.run(1, 'Hướng dẫn cấu hình SMTP gửi mail', 'Low', 'Resolved', 'Đã hỗ trợ qua UltraViewer xong');
}
const SECRET = process.env.JWT_SECRET || 'minicrm-secret-2026';

function hashPass(pw) {
    return crypto.scryptSync(pw, 'crm-salt', 32).toString('hex');
}

function signToken(payload) {
    const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.createHmac('sha256', SECRET).update(data).digest('base64url');
    return `${data}.${sig}`;
}

function verifyToken(token) {
    const [data, sig] = (token || '').split('.');
    if (!data || !sig) return null;
    const expected = crypto.createHmac('sha256', SECRET).update(data).digest('base64url');
    if (sig !== expected) return null;
    return JSON.parse(Buffer.from(data, 'base64url').toString());
}

// Seed 1 tài khoản Demo
if (db.prepare('SELECT COUNT(*) as c FROM users').get().c === 0) {
    db.prepare('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)')
        .run('Thanh Sơn (Sales)', 'son@minicrm.vn', hashPass('123456'), 'Admin');
}

app.post('/api/login', (req, res) => {
    const { email, password } = req.body;
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get((email || '').trim());
    if (!user || user.password_hash !== hashPass(password || '')) {
        return res.status(401).json({ error: 'Sai email hoặc mật khẩu!' });
    }
    const token = signToken({ id: user.id, name: user.name, role: user.role });
    res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

app.post('/api/register', (req, res) => {
    const { name, email, password } = req.body;
    if (!name || !email || !password) return res.status(400).json({ error: 'Thiếu thông tin' });
    try {
        const info = db.prepare('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)')
            .run(name.trim(), email.trim(), hashPass(password));
        const token = signToken({ id: info.lastInsertRowid, name: name.trim(), role: 'Sales' });
        res.status(201).json({ token, user: { id: info.lastInsertRowid, name: name.trim(), email: email.trim(), role: 'Sales' } });
    } catch {
        res.status(400).json({ error: 'Email đã tồn tại!' });
    }
});

// Middleware kiểm tra Token cho toàn bộ /api/* bên dưới
app.use('/api', (req, res, next) => {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const user = verifyToken(token);
    if (!user) return res.status(401).json({ error: 'Chưa đăng nhập' });
    req.user = user;
    next();
});
// API Thống kê Dashboard
app.get('/api/stats', (req, res) => {
    const totalCustomers = db.prepare('SELECT COUNT(*) as c FROM customers').get().c;
    const activeCustomers = db.prepare("SELECT COUNT(*) as c FROM customers WHERE stage = 'Customer'").get().c;
    const openTickets = db.prepare("SELECT COUNT(*) as c FROM tickets WHERE status != 'Resolved'").get().c;
    const highPriority = db.prepare("SELECT COUNT(*) as c FROM tickets WHERE priority = 'High' AND status != 'Resolved'").get().c;
    res.json({ totalCustomers, activeCustomers, openTickets, highPriority });
});

// API Khách hàng (Customers)
app.get('/api/customers', (req, res) => {
    const q = `%${(req.query.q || '').trim()}%`;
    const rows = db.prepare(
        'SELECT * FROM customers WHERE name LIKE ? OR company LIKE ? OR email LIKE ? ORDER BY id DESC'
    ).all(q, q, q);
    res.json(rows);
});

app.post('/api/customers', (req, res) => {
    const { name, company, email, phone, stage } = req.body;
    if (!name || !company || !email) return res.status(400).json({ error: 'Thiếu thông tin bắt buộc' });
    const info = db.prepare('INSERT INTO customers (name, company, email, phone, stage) VALUES (?, ?, ?, ?, ?)')
        .run(name.trim(), company.trim(), email.trim(), phone || '', stage || 'Lead');
    res.status(201).json({ id: info.lastInsertRowid });
});

app.patch('/api/customers/:id', (req, res) => {
    const { stage } = req.body;
    db.prepare('UPDATE customers SET stage = ? WHERE id = ?').run(stage, req.params.id);
    res.json({ ok: true });
});

app.delete('/api/customers/:id', (req, res) => {
    db.prepare('DELETE FROM tickets WHERE customer_id = ?').run(req.params.id);
    db.prepare('DELETE FROM customers SET id = id WHERE id = ?'); // noop check
    db.prepare('DELETE FROM customers WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
});

// API Ticket Hỗ trợ
app.get('/api/tickets', (req, res) => {
    const rows = db.prepare(`
    SELECT t.*, c.name as customer_name, c.company as customer_company
    FROM tickets t
    JOIN customers c ON t.customer_id = c.id
    ORDER BY t.id DESC
  `).all();
    res.json(rows);
});

app.post('/api/tickets', (req, res) => {
    const { customer_id, title, priority, note } = req.body;
    if (!customer_id || !title) return res.status(400).json({ error: 'Thiếu thông tin bắt buộc' });
    const info = db.prepare('INSERT INTO tickets (customer_id, title, priority, status, note) VALUES (?, ?, ?, ?, ?)')
        .run(customer_id, title.trim(), priority || 'Medium', 'Open', note || '');
    res.status(201).json({ id: info.lastInsertRowid });
});

app.patch('/api/tickets/:id', (req, res) => {
    const { status } = req.body;
    db.prepare('UPDATE tickets SET status = ? WHERE id = ?').run(status, req.params.id);
    res.json({ ok: true });
});

app.delete('/api/tickets/:id', (req, res) => {
    db.prepare('DELETE FROM tickets WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
});

app.listen(PORT, () => console.log(`MiniCRM running at http://localhost:${PORT}`));