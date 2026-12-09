const fs = require('fs');

const dataText = fs.readFileSync('darvas.json', 'utf8');
const data = JSON.parse(dataText);
if (!data || !Array.isArray(data.stocks)) {
  throw new Error('darvas.json must contain a stocks array');
}

const template = fs.readFileSync('template.html', 'utf8');
const marker = '__DATA_JSON__';
const occurrences = template.split(marker).length - 1;
if (occurrences !== 1) {
  throw new Error('template.html must contain exactly one ' + marker + ' placeholder; found ' + occurrences);
}

const html = template.replace(marker, JSON.stringify(data));
fs.writeFileSync('index.html', html);
console.log('Wrote index.html (' + (Buffer.byteLength(html) / 1024).toFixed(0) + ' KB, ' + data.stocks.length + ' stocks)');
