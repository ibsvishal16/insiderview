const fs = require('fs');
const text = fs.readFileSync('node_modules/lightweight-charts/dist/lightweight-charts.development.mjs', 'utf-8');
const regex = /addEventListener\(['"]wheel['"]/g;
let m;
while ((m = regex.exec(text)) !== null) {
  console.log('--- FOUND ---');
  console.log(text.substring(Math.max(0, m.index - 200), Math.min(text.length, m.index + 200)));
}
