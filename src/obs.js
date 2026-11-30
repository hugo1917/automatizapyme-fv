// Observabilidad mínima: logs JSON, métricas en formato Prometheus y encabezados de seguridad.
import { randomUUID } from 'node:crypto';

let sink = null;
export const setLogSink = (f) => { sink = f; };
export function log(level, msg, extra = {}) {
  if ((process.env.LOG_LEVEL || 'info') === 'silent') return;
  (sink || console.log)(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...extra }));
}

const counters = new Map(), hists = new Map();
const BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];
const key = (n, l) => n + '{' + Object.entries(l).sort().map(([k, v]) => `${k}="${String(v).replace(/["\\\n]/g, '')}"`).join(',') + '}';
export function inc(name, labels = {}, v = 1) { const k = key(name, labels); counters.set(k, (counters.get(k) || 0) + v); }
export function observe(name, labels, sec) {
  const k = key(name, labels), h = hists.get(k) || { name, labels, buckets: BUCKETS.map(() => 0), sum: 0, count: 0 };
  BUCKETS.forEach((b, i) => { if (sec <= b) h.buckets[i]++; });
  h.sum += sec; h.count++; hists.set(k, h);
}
export function renderMetrics(gauges = {}) {
  const out = [];
  for (const [k, v] of counters) out.push(`${k} ${v}`);
  for (const h of hists.values()) {
    const base = Object.entries(h.labels).map(([k, v]) => `${k}="${v}"`).join(',');
    BUCKETS.forEach((b, i) => out.push(`${h.name}_bucket{${base}${base ? ',' : ''}le="${b}"} ${h.buckets[i]}`));
    out.push(`${h.name}_bucket{${base}${base ? ',' : ''}le="+Inf"} ${h.count}`, `${h.name}_sum{${base}} ${h.sum}`, `${h.name}_count{${base}} ${h.count}`);
  }
  for (const [n, v] of Object.entries(gauges)) out.push(`${n} ${v}`);
  return out.join('\n') + '\n';
}

export function requestMiddleware(req, res, next) {
  req.id = String(req.headers['x-request-id'] || randomUUID()).slice(0, 64);
  res.setHeader('X-Request-Id', req.id);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production') res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
  const t0 = process.hrtime.bigint();
  res.on('finish', () => {
    const sec = Number(process.hrtime.bigint() - t0) / 1e9;
    const route = req.route?.path || (res.statusCode === 404 ? 'no_encontrada' : 'estatico');
    inc('http_requests_total', { method: req.method, route, status: res.statusCode });
    observe('http_request_duration_seconds', { route }, sec);
    if (route !== 'estatico') log('info', 'request', { request_id: req.id, method: req.method, route, status: res.statusCode, ms: Math.round(sec * 1000), business_id: req.u?.business_id, user_id: req.u?.id });
  });
  next();
}
