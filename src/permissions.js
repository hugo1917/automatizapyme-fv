// Fuente única de verdad de roles y permisos. El servidor la aplica en cada petición.
export const ROLES = {
  owner: ['*'],
  cashier: ['sales.create', 'products.read', 'customers.lookup', 'branches.read', 'orders.read', 'orders.write', 'crm.lookup', 'loyalty.use', 'payments.charge'],
  warehouse: [
    'products.read', 'products.write', 'stock.adjust', 'costs.read',
    'suppliers.read', 'suppliers.write', 'replenish.read', 'purchases.read', 'purchases.write',
    'branches.read', 'transfers.read', 'transfers.write', 'inventory.matrix', 'orders.read', 'orders.write',
  ],
};
export const can = (role, perm) => !!ROLES[role] && (ROLES[role].includes('*') || ROLES[role].includes(perm));

// Módulos que el dueño enciende por etapas. Los básicos (productos, ventas, inventario) siempre están activos.
export const MODULES = ['team', 'suppliers', 'purchasing', 'credit', 'payables', 'reports', 'whatsapp', 'branches', 'online_orders', 'crm', 'loyalty', 'campaigns', 'payments', 'invoicing', 'api'];
export const DEPS = { purchasing: ['suppliers'], payables: ['suppliers'], loyalty: ['crm'], campaigns: ['crm', 'whatsapp'], payments: ['online_orders'] };
