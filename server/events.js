// Canlı güncelleme (Server-Sent Events): her kayıt değişikliği, yalnızca görme yetkisi olan kullanıcılara,
// gizli alanları çıkarılmış olarak iletilir. Görünürlük değiştiğinde (devir, yetki değişikliği) istemci yeniden yüklenir.
import { viewer, redact } from './redact.js';

export function createEvents({ store, runner }) {
  const clients = new Map();
  let nextId = 1;
  const send = (c, event, data) => { try { c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); return true; } catch { return false; } };
  const drop = (c) => { clients.delete(c.id); try { c.res.end(); } catch {} };

  const ping = setInterval(() => { for (const c of clients.values()) { try { c.res.write(': ping\n\n'); } catch { drop(c); } } }, 25000);
  ping.unref();

  runner.onCommit((changes) => {
    for (const c of [...clients.values()]) {
      const user = store.get('users', c.userId);
      if (!user || user.active === false) { send(c, 'logout', { reason: 'Hesap kapatıldı' }); drop(c); continue; }
      const ctx = viewer(store, user);
      let resync = false;
      const out = [];
      for (const ch of changes) {
        if (ch.c === 'counters' || ch.c === 'files') continue;
        if (ch.c === 'users' && ch.id === user.id && ch.prev && ch.doc) {
          if (ch.prev.role !== ch.doc.role || JSON.stringify(ch.prev.perms || {}) !== JSON.stringify(ch.doc.perms || {})) { resync = true; break; }
        }
        if (ch.c === 'reservations' && ch.prev && ch.doc && ctx.seesRes(ch.prev) !== ctx.seesRes(ch.doc)) { resync = true; break; }
        const now = ch.doc ? redact(ctx, ch.c, ch.doc) : null;
        if (now) out.push([ch.seq, ch.c, ch.id, now]);
        else if (ch.prev && redact(ctx, ch.c, ch.prev)) out.push([ch.seq, ch.c, ch.id, null]);
        if (ch.c === 'reservations' && now && now.customerId && !ch.prev) {
          const cu = store.get('customers', now.customerId);
          const rc = cu && redact(ctx, 'customers', cu);
          if (rc) out.push([ch.seq, 'customers', cu.id, rc]);
        }
      }
      if (resync) send(c, 'resync', {});
      else if (out.length && !send(c, 'changes', out)) drop(c);
    }
  });

  return {
    add(req, res, sess, user) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 3000\n\n');
      const c = { id: nextId++, res, userId: user.id, sessId: sess.id };
      clients.set(c.id, c);
      send(c, 'hello', { seq: runner.seq });
      req.on('close', () => clients.delete(c.id));
    },
    kickUser(userId, { exceptSession = null, reason = '' } = {}) {
      for (const c of [...clients.values()]) if (c.userId === userId && c.sessId !== exceptSession) { send(c, 'logout', { reason }); drop(c); }
    },
    kickSession(sessId) { for (const c of [...clients.values()]) if (c.sessId === sessId) { send(c, 'logout', { reason: 'Oturum yönetici tarafından kapatıldı' }); drop(c); } },
    resyncAll() { for (const c of clients.values()) send(c, 'resync', {}); },
    count: () => clients.size,
    close() { clearInterval(ping); for (const c of [...clients.values()]) drop(c); },
  };
}
