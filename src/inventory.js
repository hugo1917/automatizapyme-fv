// Reglas de inventario por sucursal. TODO cambio de existencias pasa por aquí: actualiza el saldo de la sucursal
// y deja un movimiento en el libro. Un trigger de la base mantiene products.stock como suma de sucursales.
export async function lockStock(t, biz, branchId, productId) {
  await t.query('INSERT INTO branch_inventory(business_id,branch_id,product_id,stock) VALUES($1,$2,$3,0) ON CONFLICT (branch_id,product_id) DO NOTHING', [biz, branchId, productId]);
  const [r] = await t.query('SELECT stock FROM branch_inventory WHERE branch_id=$1 AND product_id=$2 FOR UPDATE', [branchId, productId]);
  return r.stock;
}

export async function moveStock(t, { biz, branchId, productId, delta, kind, refType = null, refId = null, userId = null }) {
  const [r] = await t.query('UPDATE branch_inventory SET stock = stock + $3, updated_at = now() WHERE branch_id=$1 AND product_id=$2 RETURNING stock', [branchId, productId, delta]);
  await t.query('INSERT INTO inventory_movements(business_id,branch_id,product_id,qty_delta,kind,ref_type,ref_id,user_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [biz, branchId, productId, delta, kind, refType, refId, userId]);
  return r.stock;
}
