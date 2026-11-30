// Reposición sencilla: promedio móvil de 4 semanas (28 días).
const r = (n, d) => Math.round(n * 10 ** d) / 10 ** d;
export const WINDOW_DAYS = 28;

export function analyze({ sold28, stock, min = 0, leadDays = 2, coverDays = 7, pack = 1, supplier = 'tu proveedor' }) {
  const daily = sold28 / WINDOW_DAYS;
  const daysLeft = daily > 0 ? stock / daily : null;
  const reorderPoint = daily * leadDays + min;          // lo que vas a vender mientras llega el pedido + colchón
  const needs = daily > 0 && stock <= reorderPoint;
  const target = daily * (leadDays + coverDays) + min;  // hasta dónde quieres llegar
  const raw = Math.max(0, Math.ceil(target - stock - 1e-9));
  const qty = needs ? Math.ceil(raw / pack) * pack : 0;
  const d1 = r(daily, 1);
  let why;
  if (daily === 0) why = 'No se vendió en las últimas 4 semanas, no conviene reponerlo.';
  else if (!needs) why = `Vendes cerca de ${d1} al día y te alcanza para ${r(daysLeft, 1)} días. Todavía no hace falta pedir.`;
  else why = `Vendes cerca de ${d1} al día y te alcanza para ${r(daysLeft, 1)} días. ${supplier} tarda ${leadDays} día(s) en entregar, así que conviene pedir ${qty} pieza(s): cubren ${coverDays} días más y dejan ${min} de colchón.`;
  return { daily: r(daily, 2), daysLeft: daysLeft === null ? null : r(daysLeft, 1), needs, qty, why };
}
