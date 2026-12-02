/** Press the Data Overall ↔ Document Control link the way a person does:
 *  open an engineering activity, Follow a group, see the figure and the same
 *  link on the group in Document Control, then Unlink. Leaves the database as
 *  it found it.
 *    node scripts/_press-activity-link.mjs [width] [height] [outDir]
 *  PRESS_BASE picks the server. Signs in with a ten-minute session in
 *  data/auth.json and removes it. Exits 1 on any failed expectation. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';
import puppeteer from 'puppeteer-core';

const B = process.env.PRESS_BASE || 'http://localhost:3211';
const W = Number(process.argv[2] || 1440);
const H = Number(process.argv[3] || 900);
const OUT = process.argv[4] || '.';
const PROJECT = 'pdemo-merbau';
const WEEK = 36;
const LEAF = 'Process Design Basis & PFD';
const GROUP = 'Process';

const AUTH = 'data/auth.json';
const token = randomBytes(32).toString('base64url');
const editAuth = (fn) => {
  const doc = JSON.parse(readFileSync(AUTH, 'utf8'));
  fn(doc);
  writeFileSync(AUTH, JSON.stringify(doc));
};
editAuth((d) => (d.sessions[token] = { id: d.accounts[0].id, exp: Date.now() + 600_000 }));

const db = new Database('data/report.db', { readonly: true });
const leaf = db.prepare('select id from wbs_nodes where project_id = ? and deskripsi = ?').get(PROJECT, LEAF);
const group = db.prepare("select id from doc_categories where project_id = ? and register = 'edl' and name = ?").get(PROJECT, GROUP);
db.close();

let failed = 0;
const check = (ok, what) => {
  if (!ok) failed++;
  console.log(ok ? '  ok  ' : '  FAIL', what);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const exe = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'].find(existsSync);
const b = await puppeteer.launch({ executablePath: exe, headless: true });
try {
  const p = await b.newPage();
  const mobile = W < 600;
  await p.setViewport({ width: W, height: H, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile });
  await p.setCookie({ name: 'lucille_session', value: token, url: B }, { name: 'figtries_open_project', value: PROJECT, url: B });
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
  const dialogText = () => p.evaluate(() => document.querySelector('[role=dialog]')?.innerText ?? '');
  const shot = (name) => p.screenshot({ path: `${OUT}/${name}-${W}.png` });
  const pressButton = async (label) => {
    const i = await p.$$eval('[role=dialog] button', (bs, l) => bs.findIndex((x) => x.textContent.trim() === l), label);
    if (i < 0) throw new Error(`no "${label}" button`);
    await (await p.$$('[role=dialog] button'))[i].click();
  };

  const openPanel = async () => {
    await p.goto(`${B}/weekly/${WEEK}/overall?item=${encodeURIComponent(leaf.id)}`, { waitUntil: 'load', timeout: 90000 });
    await p.waitForSelector('[role=dialog]', { timeout: 30000 });
    await sleep(900);
  };

  await openPanel();
  check((await dialogText()).includes('Document Control'), 'panel offers Document Control');
  await shot('1-panel-typed');

  await p.select('select[aria-label="Document Control group"]', group.id);
  await sleep(200);
  await shot('2-panel-picked');
  await pressButton('Follow');
  await p.waitForFunction(() => document.querySelector('[role=dialog]')?.innerText.includes('Follows Document Control'), { timeout: 20000 })
    .then(() => check(true, 'Follow links it'), () => check(false, 'Follow links it'));
  await sleep(600);
  const linkedText = await dialogText();
  check(!/\bSave\b/.test(linkedText), 'Save steps aside while linked');
  console.log('     panel says:', linkedText.split('\n').filter((l) => /%|Follows|document/.test(l)).slice(0, 4).join(' | '));
  await shot('3-panel-linked');

  await p.goto(`${B}/dokumen/${WEEK}/data`, { waitUntil: 'load', timeout: 90000 });
  await sleep(1500);
  const body = await p.evaluate(() => document.body.innerText);
  check(body.includes(`In Data Overall · ${LEAF}`), 'the group in Document Control shows the same link');
  const groupPct = await p.evaluate((name) => {
    const h = [...document.querySelectorAll('span')].find((s) => s.textContent.trim() === name);
    const row = h?.closest('div.relative');
    return row?.innerText.match(/([\d.]+)%/)?.[1] ?? null;
  }, GROUP);
  check(groupPct !== null && linkedText.includes(`${groupPct}%`), `Data Overall shows the group's own figure (${groupPct}%)`);
  await shot('4-dokumen-linked');

  await openPanel();
  await pressButton('Unlink');
  await p.waitForFunction(() => document.querySelector('select[aria-label="Document Control group"]'), { timeout: 20000 })
    .then(() => check(true, 'Unlink gives the typed figure back'), () => check(false, 'Unlink gives the typed figure back'));

  // The same link, made from the other side: the group's ⋯ menu.
  const fromMenu = async (value) => {
    await p.goto(`${B}/dokumen/${WEEK}/data`, { waitUntil: 'load', timeout: 90000 });
    await sleep(1200);
    await p.click(`button[aria-label="More for ${GROUP}"]`);
    await sleep(300);
    const items = await p.$$('button');
    for (const it of items) if ((await it.evaluate((x) => x.textContent.trim())) === 'Report in Data Overall') { await it.click(); break; }
    await p.waitForSelector('select[aria-label="Data Overall activity"]', { timeout: 5000 });
    await p.select('select[aria-label="Data Overall activity"]', value);
    if (value) await shot('5-dokumen-menu');
    for (const it of await p.$$('button')) if ((await it.evaluate((x) => x.textContent.trim())) === 'Save') { await it.click(); break; }
  };
  await fromMenu(leaf.id);
  await p.waitForFunction((t) => document.body.innerText.includes(t), { timeout: 20000 }, `In Data Overall · ${LEAF}`)
    .then(() => check(true, 'Document Control menu links it'), () => check(false, 'Document Control menu links it'));
  await fromMenu('');
  await p.waitForFunction((t) => !document.body.innerText.includes(t), { timeout: 20000 }, `In Data Overall · ${LEAF}`)
    .then(() => check(true, 'Document Control menu unlinks it'), () => check(false, 'Document Control menu unlinks it'));

  check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.join(' / ') : ''}`);
} finally {
  await b.close();
  editAuth((d) => delete d.sessions[token]);
  const after = new Database('data/report.db', { readonly: true });
  const left = after.prepare('select linked_category_id c from wbs_nodes where id = ?').get(leaf.id).c;
  after.close();
  check(left === null, 'database left as found');
}
console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
