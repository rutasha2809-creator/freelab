import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const src = fs.readFileSync(new URL('../js/app.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const calendar = vm.runInNewContext(src.match(/function calendarDates\(p\)\s*\{[^}]+\}/)[0] + '\ncalendarDates');
for (const [label,p,date] of [
  ['unpaid', {planDate:'2026-12-29',factDate:null},'2026-12-29'],
  ['early payment', {planDate:'2026-12-29',factDate:'2026-12-28'},'2026-12-28'],
  ['late payment', {planDate:'2026-12-28',factDate:'2026-12-29'},'2026-12-29'],
  ['same day', {planDate:'2026-12-28',factDate:'2026-12-28'},'2026-12-28'],
  ['different month', {planDate:'2027-01-01',factDate:'2026-12-31'},'2026-12-31'],
]) test(label,()=>assert.deepEqual(Array.from(calendar(p)),[date]));
test('calendar empty and occupied days both support adding payment',()=>{
  assert.match(src,/if \(!dayPayments\.length\) \{\s*openPaymentForCalendarDate\(iso\)/);
  assert.match(src,/paymentPlanDate'\)\.value = iso/);
  assert.match(html,/id="dayDetailAddPayment" data-action="calendar-add-payment"/);
});
