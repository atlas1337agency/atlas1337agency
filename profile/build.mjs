// Draws every profile card as an animated SVG. Zero dependencies (Node 22+).
import fs from 'node:fs';
import zlib from 'node:zlib';

const dir = new URL('.', import.meta.url);
const read = f => JSON.parse(fs.readFileSync(new URL(f, dir), 'utf8'));
const cfg = read('config.json'), icons = read('icons.json');

/* ---------- data ---------- */
async function gql(query, variables) {
  const r = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `bearer ${process.env.GITHUB_TOKEN}`, 'user-agent': 'profile-cards' },
    body: JSON.stringify({ query, variables })
  });
  const j = await r.json();
  if (!r.ok || j.errors) throw new Error(JSON.stringify(j.errors || j));
  return j.data;
}
async function getData() {
  if (!process.env.GITHUB_TOKEN) return sample();
  const { user: u } = await gql(`query($l:String!){user(login:$l){
    pullRequests{totalCount} issues{totalCount}
    repositories(first:100,ownerAffiliations:OWNER,privacy:PUBLIC){totalCount nodes{stargazerCount isFork
      languages(first:10,orderBy:{field:SIZE,direction:DESC}){edges{size node{name}}}}}
    contributionsCollection{totalCommitContributions
      contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}}}}`, { l: cfg.username });
  const langs = {};
  for (const r of u.repositories.nodes) if (!r.isFork)
    for (const e of r.languages.edges) langs[e.node.name] = (langs[e.node.name] || 0) + e.size;
  const c = u.contributionsCollection;
  return {
    stats: [['commits', c.totalCommitContributions], ['PRs', u.pullRequests.totalCount], ['issues', u.issues.totalCount],
      ['stars', u.repositories.nodes.reduce((a, r) => a + r.stargazerCount, 0)], ['repos', u.repositories.totalCount]],
    langs: Object.entries(langs).sort((a, b) => b[1] - a[1]),
    weeks: c.contributionCalendar.weeks.map(w => w.contributionDays.map(d => d.contributionCount)),
    total: c.contributionCalendar.totalContributions
  };
}
function sample() {
  let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const weeks = Array.from({ length: 53 }, () => Array.from({ length: 7 }, () => rnd() < .45 ? 0 : Math.floor(rnd() * 9)));
  return {
    sample: true, weeks, total: weeks.flat().reduce((a, b) => a + b, 0),
    stats: [['commits', 240], ['PRs', 18], ['issues', 9], ['stars', 12], ['repos', 8]],
    langs: [['JavaScript', 46], ['TypeScript', 24], ['HTML', 16], ['CSS', 9], ['Python', 5]]
  };
}

/* ---------- PNG reader (8-bit, non-interlaced) ---------- */
function readPNG(buf) {
  let p = 8, w, h, type, pal; const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p), t = buf.toString('ascii', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); type = d[9];
      if (d[8] !== 8 || d[12]) throw new Error('avatar.png must be 8-bit, non-interlaced'); }
    if (t === 'PLTE') pal = d;
    if (t === 'IDAT') idat.push(d);
    p += len + 12;
  }
  const n = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type], raw = zlib.inflateSync(Buffer.concat(idat)), st = w * n;
  const px = Buffer.alloc(st * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (st + 1)];
    for (let x = 0; x < st; x++) {
      const a = x >= n ? px[y * st + x - n] : 0, b = y ? px[(y - 1) * st + x] : 0, c = y && x >= n ? px[(y - 1) * st + x - n] : 0;
      const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
      px[y * st + x] = raw[y * (st + 1) + 1 + x] + pred;
    }
  }
  return { w, h, lum(x, y) {
    let i = (y * w + x) * n, r, g, b, al = 1;
    if (type === 3) { const k = px[i] * 3; [r, g, b] = [pal[k], pal[k + 1], pal[k + 2]]; }
    else if (n < 3) { r = g = b = px[i]; if (n === 2) al = px[i + 1] / 255; }
    else { [r, g, b] = [px[i], px[i + 1], px[i + 2]]; if (n === 4) al = px[i + 3] / 255; }
    return (.299 * r + .587 * g + .114 * b) * al + 255 * (1 - al);
  } };
}

/* ---------- theme ---------- */
const ACCENTS = {
  red:    { dark: ['#4a0f14', '#8a151c', '#d01f27', '#ff5a5f'], light: ['#f5c2c2', '#e8777a', '#d6202a', '#8e0f16'], bg: ['#140b0d', '#fdf3ee'] },
  silver: { dark: ['#2b2e35', '#585e69', '#9aa1ad', '#eef0f4'], light: ['#d3d6dc', '#9ba1ac', '#555c68', '#17191e'], bg: ['#0c0d10', '#f6f7f9'] }
};
function theme(mode) {
  const a = ACCENTS[cfg.accent] || ACCENTS.red, d = mode === 'dark';
  return { mode, lv: a[mode], main: a[mode][2], bg: a.bg[d ? 0 : 1], ink: d ? '#f4ecec' : '#1d1214',
    mute: d ? '#a58f91' : '#7d686a', empty: d ? '#ffffff0d' : '#00000010', edge: d ? '#ffffff12' : '#00000014' };
}

/* ---------- drawing ---------- */
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const rect = (x, y, w, h, fill, cls = '', delay = 0, r = 2, extra = '') =>
  `<rect x="${+x.toFixed(1)}" y="${+y.toFixed(1)}" width="${+w.toFixed(1)}" height="${+h.toFixed(1)}" rx="${r}" fill="${fill}"${cls ? ` class="${cls}" style="animation-delay:${delay.toFixed(2)}s"` : ''}${extra}/>`;
const text = (x, y, s, fill, size = 13, extra = '') =>
  `<text x="${x}" y="${y}" fill="${fill}" font-size="${size}" ${extra}>${esc(s)}</text>`;
const anim = (cls, delay, body) => `<g class="${cls}" style="animation-delay:${delay.toFixed(2)}s">${body}</g>`;
const icon = (key, x, y, s, color) => {
  const i = icons[key];
  return i ? `<svg x="${x}" y="${y}" width="${s}" height="${s}" viewBox="${i.box}" fill="${color}" color="${color}">${i.body}</svg>`
    : text(x + s / 2, y + s * .8, key, color, s * .75, 'text-anchor="middle" font-weight="800"');
};
const wrap = (s, n) => s.split(' ').reduce((l, w) => {
  if (l.length && (l.at(-1) + ' ' + w).length <= n) l[l.length - 1] += ' ' + w; else l.push(w); return l;
}, []);
function card(t, w, h, label, title, cmd, body) {
  const head = title ? rect(26, 22, 9, 9, t.main) + text(42, 31, title, t.ink, 14, 'font-weight="700"') +
    text(42 + title.length * 8.5 + 10, 31, cmd, t.mute, 11) : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace">
<style>
.pop,.drop,.fade,.draw{animation-duration:12s;animation-iteration-count:infinite;animation-fill-mode:both;transform-box:fill-box;transform-origin:center}
.pop{animation-name:pop}.drop{animation-name:drop}.fade{animation-name:fade}.draw{animation-name:draw;transform-origin:top}
@keyframes pop{0%{opacity:0;transform:scale(0)}5%{opacity:1;transform:scale(1)}86%{opacity:1;transform:scale(1)}91%,100%{opacity:0;transform:scale(0)}}
@keyframes drop{0%{opacity:0;transform:translateY(-60px)}6%{opacity:1;transform:translateY(3px)}8%,86%{opacity:1;transform:none}91%,100%{opacity:0}}
@keyframes fade{0%{opacity:0}5%,86%{opacity:1}91%,100%{opacity:0}}
@keyframes draw{0%{transform:scaleY(0)}22%,86%{transform:scaleY(1)}91%,100%{transform:scaleY(0)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}
</style>
<rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="12" fill="${t.bg}" stroke="${t.edge}"/>
${head}${body}</svg>`;
}

const FONT = {
  A:'01110 10001 10001 11111 10001 10001 10001', B:'11110 10001 10001 11110 10001 10001 11110', C:'01111 10000 10000 10000 10000 10000 01111',
  D:'11110 10001 10001 10001 10001 10001 11110', E:'11111 10000 10000 11110 10000 10000 11111', F:'11111 10000 10000 11110 10000 10000 10000',
  G:'01111 10000 10000 10111 10001 10001 01111', H:'10001 10001 10001 11111 10001 10001 10001', I:'11111 00100 00100 00100 00100 00100 11111',
  J:'00111 00010 00010 00010 00010 10010 01100', K:'10001 10010 10100 11000 10100 10010 10001', L:'10000 10000 10000 10000 10000 10000 11111',
  M:'10001 11011 10101 10101 10001 10001 10001', N:'10001 11001 10101 10011 10001 10001 10001', O:'01110 10001 10001 10001 10001 10001 01110',
  P:'11110 10001 10001 11110 10000 10000 10000', Q:'01110 10001 10001 10001 10101 10010 01101', R:'11110 10001 10001 11110 10100 10010 10001',
  S:'01111 10000 10000 01110 00001 00001 11110', T:'11111 00100 00100 00100 00100 00100 00100', U:'10001 10001 10001 10001 10001 10001 01110',
  V:'10001 10001 10001 10001 10001 01010 00100', W:'10001 10001 10001 10101 10101 11011 10001', X:'10001 01010 00100 00100 00100 01010 10001',
  Y:'10001 01010 00100 00100 00100 00100 00100', Z:'11111 00001 00010 00100 01000 10000 11111',
  0:'01110 10011 10101 10101 10101 11001 01110', 1:'00100 01100 00100 00100 00100 00100 01110', 3:'11110 00001 00001 01110 00001 00001 11110',
  7:'11111 00001 00010 00100 00100 00100 00100', ' ':'000 000 000 000 000 000 000'
};

/* ---------- cards ---------- */
function header(t) {
  let b = '';
  const img = readPNG(fs.readFileSync(new URL('avatar.png', dir))), N = 56, C = 5;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const x0 = Math.floor(x * img.w / N), x1 = Math.floor((x + 1) * img.w / N), y0 = Math.floor(y * img.h / N), y1 = Math.floor((y + 1) * img.h / N);
    let sum = 0, ink = 0, n = 0;
    for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) { const l = img.lum(i, j); n++; if (l < 240) { ink++; sum += l; } }
    const px = 26 + x * C, py = 20 + y * C;
    if (ink / n < .3) { b += rect(px, py, C - 1, C - 1, t.empty, '', 0, 1); continue; }
    const v = sum / ink / 255, lvl = Math.min(3, Math.floor((t.mode === 'dark' ? v : 1 - v) * 4.2));
    b += rect(px, py, C - 1, C - 1, t.empty, '', 0, 1) + rect(px, py, C - 1, C - 1, t.lv[lvl], 'pop', (x + y) * .018 + ((x * 7 + y * 13) % 10) * .03, 1);
  }
  const rows = [...cfg.name.toUpperCase()].map(c => (FONT[c] || FONT[' ']).split(' '));
  const cols = rows.reduce((a, g) => a + g[0].length + 1, 1), s = Math.min(18, 496 / cols), ox = 330, oy = 42;
  const lit = new Set(); let cx = 1;
  for (const g of rows) { g.forEach((r, y) => [...r].forEach((v, x) => v === '1' && lit.add(`${cx + x},${y + 1}`))); cx += g[0].length + 1; }
  for (let x = 0; x < cols; x++) for (let y = 0; y < 9; y++) {
    const px = ox + x * s, py = oy + y * s, h = (x * 31 + y * 17 + x * y) % 7;
    b += rect(px, py, s - 3, s - 3, t.empty);
    // random contribution noise first, then the name lights up
    if (h < 3) b += rect(px, py, s - 3, s - 3, t.lv[h], 'noise', h * .15);
    if (lit.has(`${x},${y}`)) b += rect(px, py, s - 3, s - 3, t.main, 'pop', 1.5 + x * .04 + y * .02);
  }
  b += `<style>.noise{opacity:0;animation:noise 12s infinite both}@keyframes noise{0%{opacity:0}4%,10%{opacity:1}17%,100%{opacity:0}}</style>`;
  const ty = oy + 9 * s + 34;
  wrap(cfg.tagline, 58).forEach((l, i) => b += anim('fade', 2.4 + i * .2, text(ox, ty + i * 19, l, t.ink, 14, 'font-weight="700"')));
  b += anim('fade', 3, rect(ox, ty + 34, 8, 8, t.main) + text(ox + 15, ty + 42, cfg.location, t.mute, 12));
  return card(t, 850, 320, `${cfg.name}. ${cfg.tagline}. ${cfg.location}`, '', '', b);
}
function about(t) {
  const n = cfg.about.length, h = 80 + n * 32;
  let b = rect(45, 62, 2, (n - 1) * 32, t.main, 'draw', .2, 0);
  cfg.about.forEach(([when, msg], i) => {
    const y = 62 + i * 32;
    let hash = 2166136261; for (const c of msg) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619) >>> 0;
    const head = i === 0 ? `<tspan fill="${t.main}" font-weight="700">(HEAD → main) </tspan>` : '';
    b += rect(41, y - 5, 10, 10, i ? t.main : t.bg, 'pop', .2 + i * .4, 3, i ? '' : ` stroke="${t.main}" stroke-width="2"`);
    b += anim('fade', .3 + i * .4, `<text x="66" y="${y + 4}" font-size="12" fill="${t.ink}"><tspan fill="${t.mute}">${hash.toString(16).padStart(8, '0').slice(0, 7)} </tspan>${head}${esc(msg)}</text>` +
      text(824, y + 4, when, t.mute, 11, 'text-anchor="end"'));
  });
  return card(t, 850, h, 'About: ' + cfg.about.map(a => a[1]).join('; '), 'about', 'git log --graph', b);
}
function stack(t) {
  const per = 7, w = 108, rows = Math.ceil(cfg.stack.length / per);
  let b = '';
  cfg.stack.forEach(([name, key], i) => {
    const x = 26 + (i % per) * (w + 7), y = 50 + Math.floor(i / per) * 98;
    b += anim('pop', .2 + i * .15, rect(x, y, w, 90, t.empty, '', 0, 9) + icon(key, x + w / 2 - 16, y + 18, 32, t.main) +
      text(x + w / 2, y + 74, name, t.ink, 11, 'text-anchor="middle" font-weight="700"'));
  });
  return card(t, 850, 62 + rows * 98, 'Stack: ' + cfg.stack.map(s => s[0]).join(', '), 'stack', `ls ~/stack | wc -l  ${cfg.stack.length}`, b);
}
const badge = (t, d) => d.sample ? text(824, 31, 'Sample data', t.main, 11, 'text-anchor="end" font-weight="700"') : '';
function stats(t, d) {
  const max = Math.max(1, ...d.stats.map(s => s[1]));
  let b = badge(t, d);
  d.stats.forEach(([name, v], i) => {
    const x = 60 + i * 158, blocks = v ? Math.max(1, Math.round(Math.sqrt(v / max) * 9)) : 0;
    for (let k = 0; k < 9; k++) for (let c = 0; c < 4; c++) {
      const px = x + c * 24, py = 222 - k * 18;
      b += rect(px, py, 21, 15, t.empty, '', 0, 3);
      if (k < blocks) b += rect(px, py, 21, 15, t.lv[Math.min(3, 1 + Math.floor(k / 3))], 'drop', .2 + i * .35 + k * .12 + c * .03, 3);
    }
    b += text(x + 46, 265, v.toLocaleString('en-US'), t.ink, 20, 'text-anchor="middle" font-weight="800"') +
      text(x + 46, 284, name, t.mute, 11, 'text-anchor="middle"');
  });
  return card(t, 850, 302, d.stats.map(s => `${s[1]} ${s[0]}`).join(', '), 'stats', 'git shortlog -s', b);
}
function languages(t, d) {
  let list = d.langs.slice(0, 5);
  const rest = d.langs.slice(5).reduce((a, l) => a + l[1], 0);
  if (rest) list.push(['Other', rest]);
  const total = list.reduce((a, l) => a + l[1], 0);
  // largest remainder: the squares always add up to 100
  const parts = list.map(([n, v]) => ({ n, raw: v * 100 / total, q: Math.floor(v * 100 / total) }));
  let left = total ? 100 - parts.reduce((a, p) => a + p.q, 0) : 0;
  [...parts].sort((a, b) => (b.raw - b.q) - (a.raw - a.q)).forEach(p => { if (left-- > 0) p.q++; });
  const colors = [t.lv[2], t.lv[3], t.lv[1], t.mute, t.ink, t.lv[0]];
  let b = badge(t, d), k = 0;
  for (let i = 0; i < 100; i++) b += rect(26 + (i % 20) * 24, 52 + Math.floor(i / 20) * 24, 20, 20, t.empty, '', 0, 4);
  parts.forEach((p, i) => {
    for (let j = 0; j < p.q; j++, k++) b += rect(26 + (k % 20) * 24, 52 + Math.floor(k / 20) * 24, 20, 20, colors[i], 'pop', .2 + k * .03, 4);
    b += anim('fade', .4 + i * .3, rect(540, 57 + i * 20, 10, 10, colors[i]) + text(560, 66 + i * 20, p.n, t.ink, 12) +
      text(824, 66 + i * 20, p.q + '%', t.mute, 12, 'text-anchor="end"'));
  });
  if (!total) b += text(540, 110, 'No public code yet', t.mute, 13);
  return card(t, 850, 188, 'Languages: ' + parts.map(p => `${p.n} ${p.q}%`).join(', '), 'languages', 'cloc . --percent', b);
}
function streak(t, d) {
  const days = d.weeks.flatMap((w, x) => w.map((n, i) => ({ x, y: x === 0 ? 7 - w.length + i : i, n })));
  let best = [0, 0], start = 0;
  days.forEach((q, i) => { if (!q.n) start = i + 1; else if (i + 1 - start > best[1] - best[0]) best = [start, i + 1]; });
  const max = Math.max(1, ...days.map(q => q.n)), len = best[1] - best[0];
  let b = badge(t, d);
  days.forEach((q, i) => {
    const x = 27 + q.x * 15, y = 52 + q.y * 15;
    b += rect(x, y, 12, 12, t.empty, '', 0, 3);
    if (q.n) b += rect(x, y, 12, 12, t.lv[Math.min(2, Math.floor(q.n / max * 3))], 'pop', .1 + q.x * .03, 3);
    if (i >= best[0] && i < best[1]) b += rect(x, y, 12, 12, t.lv[3], 'pop', 2 + (i - best[0]) * Math.min(.18, 3 / len), 3);
  });
  b += anim('fade', 2, text(27, 184, `longest streak: ${len} day${len === 1 ? '' : 's'}`, t.ink, 14, 'font-weight="700"') +
    text(822, 184, `${d.total.toLocaleString('en-US')} contributions in the last year`, t.mute, 12, 'text-anchor="end"'));
  return card(t, 850, 204, `Longest streak ${len} days, ${d.total} contributions`, 'streak', 'git log --since=1.year', b);
}
function project(t, p, i) {
  let b = '';
  for (let k = 0; k < 8; k++) b += rect(26 + k * 14, 22, 10, 10, t.lv[(k + i) % 4], 'pop', .1 + k * .08 + i * .2);
  b += anim('fade', .5 + i * .2, text(26, 66, p.name, t.ink, 22, 'font-weight="800"') + text(394, 66, '↗', t.main, 20, 'text-anchor="end"') +
    wrap(p.text, 49).slice(0, 3).map((l, k) => text(26, 94 + k * 18, l, t.mute, 12)).join('') +
    text(26, 162, p.platforms, t.main, 10, 'font-weight="700"'));
  return card(t, 420, 182, `${p.name}: ${p.text}`, '', '', b);
}
const LINKS = { website: 'Website', github: 'GitHub', linkedin: 'LinkedIn', instagram: 'Instagram', tiktok: 'TikTok' };
function button(t, key, i) {
  return card(t, 160, 52, LINKS[key], '', '', anim('pop', .2 + i * .25, icon(key, 24, 16, 20, t.main) +
    text(56, 31, LINKS[key], t.ink, 13, 'font-weight="700"')));
}
function footer(t) {
  let b = anim('fade', .2, text(26, 34, '$ git push origin main', t.ink, 13, 'font-weight="700"'));
  for (let i = 0; i < 50; i++) b += rect(26 + i * 16, 48, 12, 12, t.empty) + rect(26 + i * 16, 48, 12, 12, t.lv[Math.min(3, Math.floor(i / 13))], 'pop', .8 + i * .05, 2);
  b += anim('fade', 3.6, text(26, 84, 'Everything up-to-date', t.main, 13));
  return card(t, 850, 100, 'git push origin main: Everything up-to-date', '', '', b);
}

/* ---------- write ---------- */
const data = await getData();
const out = new URL('cards/', dir);
fs.mkdirSync(out, { recursive: true });
const links = Object.keys(LINKS).filter(k => cfg.links[k]);
for (const mode of ['dark', 'light']) {
  const t = theme(mode);
  const files = { header: header(t), about: about(t), stack: stack(t), stats: stats(t, data), languages: languages(t, data), streak: streak(t, data), footer: footer(t) };
  cfg.projects.forEach((p, i) => files['project-' + p.id] = project(t, p, i));
  links.forEach((k, i) => files['link-' + k] = button(t, k, i));
  for (const [n, svg] of Object.entries(files)) fs.writeFileSync(new URL(`${n}-${mode}.svg`, out), svg);
}
const pic = (name, alt, width = '100%') =>
  `<picture><source media="(prefers-color-scheme: light)" srcset="profile/cards/${name}-light.svg"><img src="profile/cards/${name}-dark.svg" alt="${esc(alt)}" width="${width}"></picture>`;
const md = [
  ...['header', 'about', 'stack', 'stats', 'languages', 'streak'].map(n => pic(n, n)),
  '<p align="center">' + cfg.projects.map(p => `<a href="${p.url}">${pic('project-' + p.id, p.name, '49%')}</a>`).join('\n') + '</p>',
  '<p align="center">' + links.map(k => `<a href="${cfg.links[k]}">${pic('link-' + k, LINKS[k], '160')}</a>`).join('\n') + '</p>',
  pic('footer', 'git push origin main')
].join('\n\n');
fs.writeFileSync(new URL('../README.md', dir), md + '\n');
console.log(data.sample ? 'Built with SAMPLE data' : 'Built with live GitHub data');
