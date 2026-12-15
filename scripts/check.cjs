// Controles antes de desplegar: nombres sin definir (ESLint), tests y build.
// Si algo falla, corta con código de error y el deploy no se hace.
const { execSync } = require('child_process');
const steps = [
  ['Revisando el código (nombres sin definir, hooks)', 'npx eslint --no-eslintrc -c .eslintrc.check.json --ext .js,.jsx --ignore-pattern "**/*.test.js" src'],
  ['Corriendo los tests', 'npx vitest run'],
  ['Revisando la sintaxis de las funciones', 'node --check functions/index.js'],
  ['Revisando la lista de staff', 'node scripts/check-staff.cjs'],
];
for (const [title, cmd] of steps) {
  console.log(`\n▶ ${title}…`);
  try { execSync(cmd, { stdio: 'inherit' }); }
  catch { console.error(`\n✖ Falló: ${title}. No se despliega nada.\n`); process.exit(1); }
}
console.log('\n✔ Controles OK\n');
