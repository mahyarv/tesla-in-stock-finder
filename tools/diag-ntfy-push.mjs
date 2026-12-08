// Replicates the extension's exact ntfy push (same fetch semantics) to find
// which variant ntfy.sh rejects. Prints status + response body per attempt.
'use strict';

const TOPIC = process.env.NTFY_TOPIC || process.argv[2] || '';
if (!TOPIC) {
  console.error('Usage: node tools/diag-ntfy-push.mjs <ntfy-topic>');
  process.exit(1);
}
const TITLE = 'Model Y Premium All-Wheel Drive — $49,790 (sample) · White · 7 seats · New vehicle';
const BODY = 'https://www.tesla.com/my/order/7SAY238_5e4c74024c3a934b77dfeec53346faa0?titleStatus=new&redirect=no#overview';

async function attempt(label, headers) {
  const t0 = Date.now();
  try {
    const res = await fetch('https://ntfy.sh/' + TOPIC, { method: 'POST', body: BODY, headers });
    const text = await res.text();
    console.log(label, '=>', res.status, res.ok ? 'OK' : 'NOT-OK', JSON.stringify(text.slice(0, 200)), (Date.now() - t0) + 'ms');
  } catch (e) {
    console.log(label, '=> REJECTED', (e && e.message) || e, (Date.now() - t0) + 'ms');
  }
}

(async () => {
  await attempt('A exact-ext   ', { 'Title': TITLE, 'Tag': 'car', 'Priority': 'max' });
  await attempt('B ascii-title ', { 'Title': TITLE.replace(/—/g, '-').replace(/·/g, '|'), 'Tag': 'car', 'Priority': 'max' });
  await attempt('C exact/nohdr ', { 'Title': TITLE });
  await attempt('D minimal     ', {});
})();
