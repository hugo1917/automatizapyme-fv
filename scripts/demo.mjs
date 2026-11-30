// Arranca con datos de ejemplo (minisúper) si la base está vacía. Compatible con Windows.
process.env.SEED_DEMO = '1'; process.env.NODE_ENV = 'development';   // los datos de ejemplo no se cargan en producción
process.env.DATA_DIR ||= './data-demo';   // base aparte: no mezcla los ejemplos con tu negocio real
if (!process.env.APP_SECRET) process.env.APP_SECRET = 'demo-local-no-usar-en-produccion';
await import('../src/server.js');
