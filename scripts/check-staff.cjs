// Verifica que las reglas de Firestore y Storage tengan exactamente los mismos
// emails de staff que functions/staff.json (la lista única). Si alguien suma
// o saca un email en un solo lugar, el deploy se corta acá.
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const want = JSON.parse(fs.readFileSync(path.join(root, 'functions/staff.json'), 'utf8')).emails.map(e => e.toLowerCase()).sort();
let ok = true;
for (const f of ['firestore.rules', 'storage.rules']) {
  const txt = fs.readFileSync(path.join(root, f), 'utf8');
  const m = txt.match(/request\.auth\.token\.email in \[([\s\S]*?)\]/);
  if (!m) { console.error(`✖ ${f}: no encontré la lista de emails de staff`); ok = false; continue; }
  const got = [...m[1].matchAll(/'([^']+)'|"([^"]+)"/g)].map(x => (x[1] || x[2]).toLowerCase()).sort();
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    console.error(`✖ ${f}: la lista de staff no coincide con functions/staff.json\n   reglas: ${got.join(', ')}\n   staff.json: ${want.join(', ')}`);
    ok = false;
  }
}
if (!ok) process.exit(1);
console.log('✔ Lista de staff igual en staff.json y en las reglas');
