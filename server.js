// Servidor de partidas para Capy Fly (sin dependencias: solo Node.js 18+)
// Uso: node server.js   (por defecto puerto 3000; o PORT=8080 node server.js)
const http = require('http');

const PORT = process.env.PORT || 3000;
const ROOM_TTL = 1000 * 60 * 30;          // una sala se borra tras 30 min sin actividad
const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin letras confusas (0/O, 1/I)
const rooms = new Map();
const claims = new Map(); // nombre -> token del dispositivo dueño
function claimName(n, tok) {
  const key = String(n || '').toUpperCase();
  if (!key || !tok) return false;
  const owner = claims.get(key);
  if (!owner) { claims.set(key, String(tok)); return true; }
  return owner === String(tok);
}
// Totales acumulados por jugador (se suman con cada envio)
const boards = { coins: new Map(), kills: new Map() };
function addTotal(name, n, v) {
  boards[name].set(n, (boards[name].get(n) || 0) + v);
}
function topBoard(name) {
  return [...boards[name]].map(([n, v]) => ({ n, v })).sort((a, b) => b.v - a.v).slice(0, 5);
}


function makeCode() {
  let c;
  do {
    c = '';
    for (let i = 0; i < 4; i++) c += CHARS[Math.floor(Math.random() * CHARS.length)];
  } while (rooms.has(c));
  return c;
}
function cleanup() {
  const now = Date.now();
  for (const [code, r] of rooms) if (now - r.last > ROOM_TTL) rooms.delete(code);
}
setInterval(cleanup, 60000).unref();

function send(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 4096) { reject(new Error('big')); req.destroy(); } });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(e); } });
  });
}
const clean = (s, n) => String(s || '').replace(/[^\p{L}\p{N} ]/gu, '').slice(0, n);

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  const url = new URL(req.url, 'http://x');
  const path = url.pathname;
  try {
    // Crear sala: el host recibe un código de 4 letras/números
    if (req.method === 'POST' && path === '/crear') {
      const b = await readBody(req);
      const hn = clean(b.n, 20) || 'JUGADOR';
      if (!claimName(hn, b.tok)) return send(res, 403, { error: 'nombre en uso' });
      const code = makeCode();
      const host = { id: Math.random().toString(36).slice(2, 10), n: clean(b.n, 20) || 'JUGADOR', k: 0, c: 0, done: false };
      rooms.set(code, { players: [host], last: Date.now(), started: false });
      return send(res, 200, { code, id: host.id });
    }
    // Unirse con código
    if (req.method === 'POST' && path === '/unirse') {
      const b = await readBody(req);
      const code = clean(b.code, 4).toUpperCase();
      const r = rooms.get(code);
      if (!r) return send(res, 404, { error: 'no existe' });
      if (r.players.length >= 2) return send(res, 409, { error: 'llena' });
      const gn = clean(b.n, 20) || 'JUGADOR';
      if (!claimName(gn, b.tok)) return send(res, 403, { error: 'nombre en uso' });
      const p = { id: Math.random().toString(36).slice(2, 10), n: gn, k: 0, c: 0, done: false };
      r.players.push(p); r.last = Date.now();
      return send(res, 200, { code, id: p.id });
    }
    // Reportar progreso propio (k = naranjas, c = monedas, done = partida terminada)
    if (req.method === 'POST' && path === '/progreso') {
      const b = await readBody(req);
      const r = rooms.get(String(b.code || '').toUpperCase());
      if (!r) return send(res, 404, { error: 'no existe' });
      const me = r.players.find(p => p.id === b.id);
      if (!me) return send(res, 404, { error: 'jugador no está' });
      me.k = Math.max(0, b.k | 0); me.c = Math.max(0, b.c | 0); me.done = !!b.done;
      if (typeof b.s === 'number') me.s = b.s | 0;
      if (typeof b.x === 'number' && typeof b.y === 'number') { me.x = Math.max(-50, Math.min(400, b.x)); me.y = Math.max(-50, Math.min(300, b.y)); }
      r.last = Date.now();
      return send(res, 200, { ok: true });
    }
    // Estado de la sala (lo ven ambos jugadores)
    if (req.method === 'GET' && path === '/estado') {
      const r = rooms.get(String(url.searchParams.get('code') || '').toUpperCase());
      if (!r) return send(res, 404, { error: 'no existe' });
      r.last = Date.now();
      return send(res, 200, {
        jugadores: r.players.map(p => ({ id: p.id, n: p.n, k: p.k, c: p.c, done: p.done, x: p.x, y: p.y, s: p.s | 0 })),
        listos: r.players.length === 2,
      });
    }
    // Tabla de mejores puntajes en linea (GET = ver, POST = enviar partida)
    if (path === '/tabla') {
      if (req.method === 'GET') {
        return send(res, 200, { coins: topBoard('coins'), kills: topBoard('kills') });
      }
      if (req.method === 'POST') {
        const b = await readBody(req);
        const n = clean(b.n, 20) || 'JUGADOR';
        if (!claimName(n, b.tok)) return send(res, 403, { error: 'nombre en uso' });
        const c = Math.max(0, Math.min(1000000, Number(b.coins) | 0));
        const k = Math.max(0, Math.min(1000000, Number(b.kills) | 0));
        if (c > 0) addTotal('coins', n, c);
        if (k > 0) addTotal('kills', n, k);
        return send(res, 200, { ok: true });
      }
    }
    send(res, 404, { error: 'ruta no existe' });
  } catch (e) {
    send(res, 400, { error: 'pedido invalido' });
  }
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => console.log('Capy Fly servidor en puerto ' + PORT));
}
module.exports = { server, rooms };
