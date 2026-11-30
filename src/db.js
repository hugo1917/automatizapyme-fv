// Adaptador de base de datos con aislamiento por negocio.
// Dentro de tenantContext.run({ businessId }, ...) CADA consulta corre con SET LOCAL ROLE app_runtime y
// app.business_id fijado, de modo que PostgreSQL (RLS) filtra por negocio aunque el código olvide un WHERE.
// Fuera de ese contexto (login, alta, tareas internas) corre como el dueño de la base.
import { AsyncLocalStorage } from 'node:async_hooks';

export const tenantContext = new AsyncLocalStorage();

async function openRaw({ url, dataDir }) {
  if (url) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: url, max: Number(process.env.DB_POOL_MAX || 10) });
    return {
      plain: async (s, p) => (await pool.query(s, p)).rows,
      exec: (s) => pool.query(s),
      transaction: async (fn) => {
        const c = await pool.connect();
        try {
          await c.query('BEGIN');
          const out = await fn({ query: async (s, p) => (await c.query(s, p)).rows });
          await c.query('COMMIT');
          return out;
        } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
      },
      close: () => pool.end(),
    };
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite(dataDir);
  await db.waitReady;
  return {
    plain: async (s, p) => (await db.query(s, p)).rows,
    exec: (s) => db.exec(s),
    transaction: (fn) => db.transaction((t) => fn({ query: async (s, p) => (await t.query(s, p)).rows })),
    close: () => db.close(),
  };
}

export async function openDb({ url = process.env.DATABASE_URL, dataDir } = {}) {
  const raw = await openRaw({ url, dataDir });
  const scope = async (t) => {
    const ctx = tenantContext.getStore();
    if (ctx?.businessId) {
      await t.query("SELECT set_config('app.business_id', $1, true)", [ctx.businessId]);
      await t.query('SET LOCAL ROLE app_runtime');
    }
    return t;
  };
  return {
    query: async (s, p) => (tenantContext.getStore()?.businessId ? raw.transaction(async (t) => (await scope(t)).query(s, p)) : raw.plain(s, p)),
    tx: (fn) => raw.transaction(async (t) => fn(await scope(t))),
    exec: raw.exec,
    close: raw.close,
  };
}

// Comprobación de arranque: el rol de la app no puede saltarse RLS y un negocio inexistente no ve nada.
export async function verifyIsolation(db) {
  try {
    const [r] = await tenantContext.run({ businessId: '00000000-0000-0000-0000-000000000000' }, () => db.query(
      'SELECT current_user AS u, (SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user) AS bypass, (SELECT count(*)::int FROM products) AS visible'));
    return r.u === 'app_runtime' && r.bypass === false && r.visible === 0;
  } catch { return false; }
}
