import https from 'node:https';
import dns from 'node:dns';

const U = 'https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=186.ACA&klt=101&fqt=0&lmt=10&end=20500101&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57';
const count = (t) => { try { return (((JSON.parse(t).data) || {}).klines || []).length; } catch (e) { return 'parse-err'; } };

await new Promise((res) => {
  https.get(U, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (r) => {
    let b = '';
    r.on('data', (c) => { b += c; });
    r.on('end', () => { console.log('https.get', r.statusCode, b.length, 'klines', count(b)); res(); });
  }).on('error', (e) => { console.log('https.get ERR', e.message); res(); });
});

dns.setDefaultResultOrder('ipv4first');
try {
  const r = await fetch(U, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12000) });
  const t = await r.text();
  console.log('fetch ipv4first', r.status, t.length, 'klines', count(t));
} catch (e) { console.log('fetch ipv4first ERR', e.message, e.cause && e.cause.message); }

try {
  const r = await fetch(U, { headers: { 'User-Agent': 'Mozilla/5.0', Connection: 'close' }, signal: AbortSignal.timeout(12000) });
  const t = await r.text();
  console.log('fetch conn-close', r.status, t.length, 'klines', count(t));
} catch (e) { console.log('fetch conn-close ERR', e.message, e.cause && e.cause.message); }

const U2 = U.replace('186.ACA', '105.TECH');
try {
  const r = await fetch(U2, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(12000) });
  const t = await r.text();
  console.log('fetch 105.TECH', r.status, t.length, 'klines', count(t));
} catch (e) { console.log('fetch 105 ERR', e.message, e.cause && e.cause.message); }
