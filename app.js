{
/* ---------- i18n ---------- */
const T = {
  pt: { import: 'Importar livro', formats: 'EPUB, PDF, TXT, HTML ou Markdown. Também pode arrastar ficheiros para aqui.', library: 'Biblioteca',
    lang: 'Língua', voice: 'Voz', speed: 'Velocidade', sleep: 'Desligar', endch: 'Fim do capítulo', opening: 'A abrir o livro…',
    emptyT: 'Ouça os seus livros', emptyP: 'Importe um EPUB, PDF ou TXT e o Aloud lê-o em voz alta, em português ou inglês, enquanto acompanha o texto.',
    prevch: '← Capítulo anterior', nextch: 'Capítulo seguinte →', left: 'falta ~', min: 'min', noVoice: 'Sem vozes para esta língua neste dispositivo',
    noSpeech: 'Este navegador não suporta síntese de voz.', added: 'Livro adicionado', failed: 'Não foi possível abrir', drm: 'Este EPUB parece protegido por DRM.',
    del: 'Remover', end: 'Fim do livro', sleepOff: 'Temporizador terminou', sample: 'Exemplo', ch: 'Capítulo', pages: 'Páginas', part: 'Parte' },
  en: { import: 'Import book', formats: 'EPUB, PDF, TXT, HTML or Markdown. You can also drop files here.', library: 'Library',
    lang: 'Language', voice: 'Voice', speed: 'Speed', sleep: 'Sleep', endch: 'End of chapter', opening: 'Opening book…',
    emptyT: 'Listen to your books', emptyP: 'Import an EPUB, PDF or TXT and Aloud reads it aloud, in Portuguese or English, while you follow the text.',
    prevch: '← Previous chapter', nextch: 'Next chapter →', left: '~', min: 'min left', noVoice: 'No voices for this language on this device',
    noSpeech: 'This browser does not support speech synthesis.', added: 'Book added', failed: 'Could not open', drm: 'This EPUB looks DRM-protected.',
    del: 'Remove', end: 'End of book', sleepOff: 'Sleep timer ended', sample: 'Sample', ch: 'Chapter', pages: 'Pages', part: 'Part' }
};
const store = {
  get(k, d) { try { const v = localStorage.getItem('aloud:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('aloud:' + k, JSON.stringify(v)); } catch {} }
};
let ui = store.get('ui', (navigator.language || 'pt').startsWith('pt') ? 'pt' : 'en');
const t = k => T[ui][k] || k;
const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- storage (IndexedDB, falls back to memory) ---------- */
const db = (() => {
  let dbp = null; const mem = new Map();
  try {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open('aloud', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('books', { keyPath: 'id' });
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    }).catch(() => null);
  } catch { dbp = Promise.resolve(null); }
  const tx = async (mode, fn) => {
    const d = await dbp; if (!d) return fn(null);
    return new Promise((res, rej) => { const s = d.transaction('books', mode).objectStore('books'); const r = fn(s); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  };
  return {
    all: () => tx('readonly', s => s ? s.getAll() : { result: [...mem.values()] }).then(r => r?.result ?? r).catch(() => [...mem.values()]),
    put: b => { mem.set(b.id, b); return tx('readwrite', s => s ? s.put(b) : {}).catch(() => {}); },
    del: id => { mem.delete(id); return tx('readwrite', s => s ? s.delete(id) : {}).catch(() => {}); }
  };
})();

/* ---------- text helpers ---------- */
const STOP = {
  pt: ['de', 'que', 'não', 'uma', 'para', 'com', 'os', 'as', 'do', 'da', 'em', 'um', 'se', 'ao', 'mais', 'mas', 'foi', 'ele', 'ela', 'é', 'são', 'também', 'quando', 'muito', 'pelo', 'pela'],
  en: ['the', 'and', 'of', 'to', 'is', 'was', 'that', 'in', 'it', 'he', 'she', 'with', 'for', 'as', 'his', 'her', 'had', 'not', 'but', 'they', 'you', 'this', 'have', 'be', 'at']
};
function detectLang(text) {
  const w = text.toLowerCase().slice(0, 40000).match(/[a-zà-ÿ]+/g) || [];
  const sets = { pt: new Set(STOP.pt), en: new Set(STOP.en) };
  let pt = 0, en = 0; for (const x of w) { if (sets.pt.has(x)) pt++; if (sets.en.has(x)) en++; }
  return pt > en ? 'pt' : 'en';
}
const clean = s => s.replace(/­/g, '').replace(/\s+/g, ' ').trim();
function sentences(p, lang) {
  let out = [];
  if (window.Intl && Intl.Segmenter) {
    for (const x of new Intl.Segmenter(lang, { granularity: 'sentence' }).segment(p)) if (x.segment.trim()) out.push(x.segment.trim());
  } else out = p.match(/[^.!?…]+[.!?…]+["'”’»)]*|\S[^.!?…]*$/g)?.map(s => s.trim()) || [p];
  // keep each utterance short: some engines cut off long ones
  const res = [];
  for (let s of out) {
    while (s.length > 260) {
      let cut = Math.max(s.lastIndexOf(', ', 240), s.lastIndexOf('; ', 240), s.lastIndexOf(': ', 240));
      if (cut < 80) cut = s.lastIndexOf(' ', 240); if (cut < 40) cut = 240;
      res.push(s.slice(0, cut + 1).trim()); s = s.slice(cut + 1).trim();
    }
    if (s) res.push(s);
  }
  return res;
}
const words = b => b.chapters.reduce((n, c) => n + c.paras.join(' ').split(/\s+/).length, 0);

/* ---------- importers ---------- */
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const BLOCK = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,dt,dd,figcaption,td';
function htmlParas(doc) {
  doc.querySelectorAll('script,style,nav[epub\\:type=toc],aside[epub\\:type=footnote]').forEach(n => n.remove());
  const body = doc.body || doc.documentElement; const out = [];
  const blocks = [...body.querySelectorAll(BLOCK)].filter(n => !n.querySelector(BLOCK));
  if (blocks.length) blocks.forEach(n => { const s = clean(n.textContent); if (s) out.push(s); });
  else clean(body.textContent || '').split(/(?<=[.!?])\s{2,}/).forEach(s => s && out.push(s));
  // divs with loose text not inside known blocks
  if (!out.length) body.querySelectorAll('div').forEach(n => { if (![...n.children].length) { const s = clean(n.textContent); if (s) out.push(s); } });
  const h = body.querySelector('h1,h2,h3');
  return { title: h ? clean(h.textContent) : '', paras: out };
}
async function readEpub(file) {
  const zip = await JSZip.loadAsync(file);
  if (zip.file('META-INF/encryption.xml')) {
    const enc = await zip.file('META-INF/encryption.xml').async('string');
    if (/EncryptedData/.test(enc) && !/font/i.test(enc)) throw new Error(t('drm'));
  }
  const xml = s => new DOMParser().parseFromString(s, 'application/xml');
  const cont = xml(await zip.file('META-INF/container.xml').async('string'));
  const opfPath = cont.querySelector('rootfile').getAttribute('full-path');
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const opf = xml(await zip.file(opfPath).async('string'));
  const meta = n => clean(opf.getElementsByTagNameNS('*', n)[0]?.textContent || '');
  const man = {}; for (const it of opf.getElementsByTagNameNS('*', 'item')) man[it.getAttribute('id')] = it.getAttribute('href');
  const chapters = [];
  for (const ref of opf.getElementsByTagNameNS('*', 'itemref')) {
    const href = man[ref.getAttribute('idref')]; if (!href) continue;
    const path = decodeURIComponent(base + href).replace(/[^/]+\/\.\.\//g, '');
    const f = zip.file(path); if (!f) continue;
    const doc = new DOMParser().parseFromString(await f.async('string'), 'text/html');
    const { title, paras } = htmlParas(doc);
    if (paras.join(' ').length < 40) continue;
    chapters.push({ title: title || `${t('ch')} ${chapters.length + 1}`, paras });
  }
  return { title: meta('title') || file.name.replace(/\.epub$/i, ''), author: meta('creator'), langHint: meta('language'), chapters };
}
async function readPdf(file) {
  const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const tc = await (await pdf.getPage(i)).getTextContent();
    let txt = '', lastY = null;
    for (const it of tc.items) {
      const y = it.transform?.[5];
      if (lastY != null && y != null && Math.abs(y - lastY) > (it.height || 10) * 1.8) txt += '\n\n';
      else if (txt && !/[\s-]$/.test(txt)) txt += ' ';
      txt += it.str; if (it.hasEOL) txt += ' '; lastY = y;
    }
    txt = txt.replace(/(\w)- (\w)/g, '$1$2');
    pages.push(txt.split(/\n{2,}/).map(clean).filter(s => s.length > 1));
  }
  const info = (await pdf.getMetadata().catch(() => null))?.info || {};
  const chapters = []; const per = 8;
  for (let i = 0; i < pages.length; i += per) {
    const paras = pages.slice(i, i + per).flat();
    if (paras.length) chapters.push({ title: `${t('pages')} ${i + 1}–${Math.min(i + per, pages.length)}`, paras });
  }
  const bad = s => /^(untitled|anonymous|unknown|microsoft word.*)$/i.test(s) ? '' : s;
  return { title: bad(clean(info.Title || '')) || file.name.replace(/\.pdf$/i, ''), author: bad(clean(info.Author || '')), chapters };
}
async function readText(file) {
  let raw = await file.text();
  if (/\.html?$/i.test(file.name)) {
    const doc = new DOMParser().parseFromString(raw, 'text/html');
    const { paras } = htmlParas(doc);
    return { title: clean(doc.title || '') || file.name.replace(/\.\w+$/, ''), chapters: splitChapters(paras) };
  }
  if (/\.md$/i.test(file.name)) raw = raw.replace(/^#{1,6}\s*/gm, '\n\n# ').replace(/[*_`>]/g, '');
  const paras = raw.replace(/\r/g, '').split(/\n\s*\n/).map(clean).filter(Boolean);
  return { title: file.name.replace(/\.\w+$/, '').replace(/[_-]+/g, ' '), chapters: splitChapters(paras) };
}
function splitChapters(paras) {
  const head = /^(#\s|cap[ií]tulo\b|chapter\b|parte\b|part\b|livro\b|book\b|[IVXLC]+\.?$)/i;
  const chapters = []; let cur = null;
  for (const p of paras) {
    if ((head.test(p) && p.length < 80) || !cur || (cur.paras.length > 80 && !chapters.some(c => c.h))) {
      const isH = head.test(p) && p.length < 80;
      cur = { title: isH ? p.replace(/^#\s*/, '') : `${t('part')} ${chapters.length + 1}`, paras: [], h: isH }; chapters.push(cur);
      if (isH) continue;
    }
    cur.paras.push(p);
  }
  return chapters.filter(c => c.paras.length).map(({ title, paras }) => ({ title, paras }));
}
async function importFile(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  const r = ext === 'epub' ? await readEpub(file) : ext === 'pdf' ? await readPdf(file) : await readText(file);
  if (!r.chapters.length) throw new Error('empty');
  const sample = r.chapters.map(c => c.paras.join(' ')).join(' ');
  const hint = (r.langHint || '').slice(0, 2).toLowerCase();
  const book = { id: uid(), title: r.title, author: r.author || '', format: ext, chapters: r.chapters, lang: 'auto',
    detected: ['pt', 'en'].includes(hint) ? hint : detectLang(sample), pos: { ch: 0, s: 0 }, added: Date.now() };
  book.words = words(book);
  await db.put(book); return book;
}

/* ---------- sample books ---------- */
const SAMPLES = [
  { id: 'sample-pt', title: 'Dom Casmurro', author: 'Machado de Assis', format: 'txt', lang: 'auto', detected: 'pt', sample: true, chapters: [
    { title: 'I — Do título', paras: [
      'Uma noite destas, vindo da cidade para o Engenho Novo, encontrei no trem da Central um rapaz aqui do bairro, que eu conheço de vista e de chapéu. Cumprimentou-me, sentou-se ao pé de mim, falou da lua e dos ministros, e acabou recitando-me versos.',
      'A viagem era curta, e os versos pode ser que não fossem inteiramente maus. Sucedeu, porém, que, como eu estava cansado, fechei os olhos três ou quatro vezes; tanto bastou para que ele interrompesse a leitura e metesse os versos no bolso.',
      '— Continue, disse eu acordando.',
      '— Já acabei, murmurou ele.',
      '— São muito bonitos.',
      'Vi-lhe fazer um gesto para tirá-los outra vez do bolso, mas não passou do gesto; estava amuado. No dia seguinte entrou a dizer de mim nomes feios, e acabou alcunhando-me Dom Casmurro.'] }] },
  { id: 'sample-en', title: 'Alice’s Adventures in Wonderland', author: 'Lewis Carroll', format: 'txt', lang: 'auto', detected: 'en', sample: true, chapters: [
    { title: 'I — Down the Rabbit-Hole', paras: [
      'Alice was beginning to get very tired of sitting by her sister on the bank, and of having nothing to do: once or twice she had peeped into the book her sister was reading, but it had no pictures or conversations in it, “and what is the use of a book,” thought Alice, “without pictures or conversations?”',
      'So she was considering in her own mind (as well as she could, for the hot day made her feel very sleepy and stupid), whether the pleasure of making a daisy-chain would be worth the trouble of getting up and picking the daisies, when suddenly a White Rabbit with pink eyes ran close by her.',
      'There was nothing so very remarkable in that; nor did Alice think it so very much out of the way to hear the Rabbit say to itself, “Oh dear! Oh dear! I shall be late!”'] }] }
];

/* ---------- state ---------- */
let books = [], book = null, sents = [], idx = 0, playing = false, token = 0, voices = [], sleepAt = 0, sleepCh = false;
const synth = window.speechSynthesis;
const els = { reader: $('reader'), scroller: $('scroller'), books: $('books'), chapter: $('chapter'), voice: $('voice'), lang: $('lang'), rate: $('rate'), seek: $('seek') };

function toast(msg) { const e = $('toast'); e.textContent = msg; e.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => e.classList.remove('on'), 3200); }
const bookLang = () => book ? (book.lang === 'auto' ? book.detected : book.lang) : 'pt';
const hue = s => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

function applyUI() {
  document.documentElement.lang = ui;
  document.querySelectorAll('[data-t]').forEach(e => e.textContent = t(e.dataset.t));
  document.querySelectorAll('[data-ui]').forEach(b => b.classList.toggle('on', b.dataset.ui === ui));
  renderLibrary(); renderChapter(false);
}

function renderLibrary() {
  els.books.innerHTML = books.map(b => {
    const total = b.chapters.length, pct = Math.round(((b.pos?.ch || 0) / total) * 100);
    const L = (b.lang === 'auto' ? b.detected : b.lang).toUpperCase();
    return `<li class="book${book && b.id === book.id ? ' on' : ''}" data-id="${esc(b.id)}" tabindex="0">
      <span class="cover" style="background:hsl(${hue(b.title)} 45% 42%)">${esc((b.title[0] || '?').toUpperCase())}</span>
      <span><span class="t">${esc(b.title)}</span><span class="m">${esc(b.author || b.format.toUpperCase())} · ${L}${b.sample ? ' · ' + esc(t('sample')) : ''}</span><span class="bar"><i style="width:${pct}%"></i></span></span>
      <button class="del" data-del="${esc(b.id)}" aria-label="${esc(t('del'))}" title="${esc(t('del'))}">✕</button></li>`;
  }).join('');
}

function renderChapter(scroll = true) {
  if (!book) {
    $('title').textContent = 'Aloud'; $('author').textContent = ''; els.chapter.innerHTML = '';
    els.reader.innerHTML = `<div class="empty"><img src="icons/icon-192.png" alt="" width="128" height="128" style="border-radius:28px;box-shadow:0 18px 40px -18px #3a0a6a"><h3>${esc(t('emptyT'))}</h3><p>${esc(t('emptyP'))}</p></div>`;
    sents = []; updateProgress(); return;
  }
  const ch = book.chapters[book.pos.ch]; const lang = bookLang();
  $('title').textContent = book.title; $('author').textContent = book.author || '';
  els.chapter.innerHTML = book.chapters.map((c, i) => `<option value="${i}"${i === book.pos.ch ? ' selected' : ''}>${esc(c.title.slice(0, 70))}</option>`).join('');
  els.lang.value = book.lang;
  sents = []; let html = `<article class="page"><h3>${esc(ch.title)}</h3>`;
  ch.paras.forEach((p, pi) => {
    if (pi === 0 && p === ch.title) return;
    html += '<p>' + sentences(p, lang).map(s => { sents.push(s); return `<span class="s" data-i="${sents.length - 1}">${esc(s)}</span>`; }).join(' ') + '</p>';
  });
  const n = book.pos.ch, last = book.chapters.length - 1;
  html += `<nav class="chnav"><button data-go="${n - 1}"${n === 0 ? ' disabled' : ''}>${esc(t('prevch'))}</button><button data-go="${n + 1}"${n >= last ? ' disabled' : ''}>${esc(t('nextch'))}</button></nav></article>`;
  els.reader.innerHTML = html;
  idx = Math.min(book.pos.s || 0, Math.max(sents.length - 1, 0));
  els.seek.max = Math.max(sents.length - 1, 0);
  highlight(scroll); fillVoices();
}

function highlight(scroll = true, word) {
  els.reader.querySelectorAll('.s.cur').forEach(e => { e.classList.remove('cur'); e.textContent = sents[e.dataset.i]; });
  const e = els.reader.querySelector(`.s[data-i="${idx}"]`); if (!e) return updateProgress();
  e.classList.add('cur');
  if (word) { const s = sents[idx]; e.innerHTML = esc(s.slice(0, word[0])) + '<mark>' + esc(s.slice(word[0], word[1])) + '</mark>' + esc(s.slice(word[1])); }
  if (scroll) {
    const r = e.getBoundingClientRect(), v = els.scroller.getBoundingClientRect();
    if (r.top < v.top + 60 || r.bottom > v.bottom - 60) els.scroller.scrollTo({ top: els.scroller.scrollTop + r.top - v.top - v.height * 0.33 });
  }
  updateProgress();
}

function updateProgress() {
  els.seek.value = idx;
  if (!book) { $('pct').textContent = '0%'; $('left').textContent = ''; return; }
  const totalCh = book.chapters.length, frac = (book.pos.ch + (sents.length ? idx / sents.length : 0)) / totalCh;
  $('pct').textContent = Math.round(frac * 100) + '%';
  const rate = +els.rate.value, wpm = 165 * rate;
  const leftWords = sents.slice(idx).join(' ').split(/\s+/).length;
  $('left').textContent = `${t('left')}${Math.max(1, Math.round(leftWords / wpm))} ${t('min')}`;
}

let saveT; function save() { if (!book) return; book.pos.s = idx; clearTimeout(saveT); saveT = setTimeout(() => { if (!book.sample) db.put(book); else store.set('pos:' + book.id, book.pos); }, 600); }

/* ---------- voices ---------- */
function fillVoices() {
  if (!synth) return;
  voices = synth.getVoices();
  const L = bookLang();
  const list = voices.filter(v => v.lang.toLowerCase().replace('_', '-').startsWith(L))
    .sort((a, b) => (b.localService === false) - (a.localService === false) || a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name));
  const saved = store.get('voice:' + L, '');
  els.voice.innerHTML = list.length ? list.map(v => `<option value="${esc(v.voiceURI)}"${v.voiceURI === saved ? ' selected' : ''}>${esc(v.name.replace(/^(Microsoft|Google)\s+/, ''))} (${esc(v.lang)})</option>`).join('')
    : `<option value="">${esc(t('noVoice'))}</option>`;
  if (!saved && list.length) { const pref = list.find(v => /natural|neural|online|premium|enhanced/i.test(v.name)) || list.find(v => v.default) ; if (pref) els.voice.value = pref.voiceURI; }
}
const currentVoice = () => voices.find(v => v.voiceURI === els.voice.value);

/* ---------- playback ---------- */
function setPlaying(p) {
  playing = p;
  $('playic').innerHTML = p ? '<path d="M6 4h4v16H6zM14 4h4v16h-4z"/>' : '<path d="M7 4v16l13-8z"/>';
  $('play').setAttribute('aria-label', p ? 'Pausa' : 'Ler');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = p ? 'playing' : 'paused';
}
function stop() { token++; synth && synth.cancel(); setPlaying(false); highlight(false); }
function speak() {
  if (!synth) return toast(t('noSpeech'));
  if (!book || !sents.length) return;
  const my = ++token; synth.cancel();
  if (sleepAt && Date.now() > sleepAt) { sleepAt = 0; $('sleep').value = '0'; toast(t('sleepOff')); return setPlaying(false); }
  const u = new SpeechSynthesisUtterance(sents[idx]);
  const v = currentVoice(); if (v) u.voice = v;
  u.lang = v?.lang || (bookLang() === 'pt' ? 'pt-PT' : 'en-US');
  u.rate = +els.rate.value;
  u.onboundary = e => { if (my !== token || e.name === 'sentence') return; const s = sents[idx]; const end = e.charLength ? e.charIndex + e.charLength : (s.slice(e.charIndex).search(/[\s,.;:!?]/) + e.charIndex); highlight(false, [e.charIndex, end > e.charIndex ? end : s.length]); };
  u.onend = () => { if (my === token) advance(); };
  u.onerror = e => { if (my === token && e.error !== 'interrupted' && e.error !== 'canceled') advance(); };
  highlight(true); setPlaying(true);
  // Safari/Chrome sometimes need a tick after cancel()
  setTimeout(() => { if (my === token) synth.speak(u); }, 30);
}
function advance() {
  if (idx < sents.length - 1) { idx++; save(); return speak(); }
  if (sleepCh) { sleepCh = false; $('sleep').value = '0'; toast(t('sleepOff')); return stopAtEnd(); }
  if (book.pos.ch < book.chapters.length - 1) { book.pos.ch++; book.pos.s = 0; renderChapter(); renderLibrary(); save(); return speak(); }
  toast(t('end')); stopAtEnd();
}
function stopAtEnd() { token++; setPlaying(false); highlight(false); save(); }
function toggle() { playing ? (stop(), save()) : speak(); }
function jump(i) { idx = Math.max(0, Math.min(sents.length - 1, i)); save(); playing ? speak() : highlight(); }
function goChapter(n) {
  if (!book || n < 0 || n >= book.chapters.length) return;
  const was = playing; token++; synth && synth.cancel();
  book.pos = { ch: n, s: 0 }; renderChapter(); renderLibrary(); save(); els.scroller.scrollTop = 0;
  was ? speak() : setPlaying(false);
}
async function openBook(id) {
  stop(); book = books.find(b => b.id === id) || null;
  if (book) store.set('last', book.id);
  renderChapter(); renderLibrary(); $('app').classList.remove('open');
}

/* ---------- events ---------- */
$('play').onclick = toggle;
$('prev').onclick = () => jump(idx - 1);
$('next').onclick = () => jump(idx + 1);
els.seek.oninput = () => jump(+els.seek.value);
els.chapter.onchange = () => goChapter(+els.chapter.value);
els.rate.oninput = () => { $('rateo').textContent = (+els.rate.value).toFixed(1) + '×'; store.set('rate', +els.rate.value); updateProgress(); };
els.rate.onchange = () => { if (playing) speak(); };
els.voice.onchange = () => { store.set('voice:' + bookLang(), els.voice.value); if (playing) speak(); };
els.lang.onchange = () => { if (!book) return; book.lang = els.lang.value; if (!book.sample) db.put(book); const was = playing; stop(); renderChapter(false); renderLibrary(); if (was) speak(); };
$('sleep').onchange = e => { const v = e.target.value; sleepCh = v === 'ch'; sleepAt = v === '0' || sleepCh ? 0 : Date.now() + v * 60000; };
els.reader.onclick = e => {
  const s = e.target.closest('.s'); if (s) return jump(+s.dataset.i);
  const g = e.target.closest('[data-go]'); if (g && !g.disabled) goChapter(+g.dataset.go);
};
els.books.onclick = async e => {
  const d = e.target.closest('[data-del]');
  if (d) { e.stopPropagation(); const id = d.dataset.del; if (book?.id === id) { stop(); book = null; renderChapter(); } books = books.filter(b => b.id !== id); if (id.startsWith('sample')) store.set('hide:' + id, true); else await db.del(id); return renderLibrary(); }
  const li = e.target.closest('.book'); if (li) openBook(li.dataset.id);
};
els.books.onkeydown = e => { if (e.key === 'Enter' && e.target.classList.contains('book')) openBook(e.target.dataset.id); };
document.querySelectorAll('[data-ui]').forEach(b => b.onclick = () => { ui = b.dataset.ui; store.set('ui', ui); applyUI(); });
$('menu').onclick = () => $('app').classList.toggle('open');
els.scroller.addEventListener('click', () => $('app').classList.remove('open'));

async function handleFiles(files) {
  for (const f of files) {
    $('busy').classList.add('on');
    try { const b = await importFile(f); books.unshift(b); toast(t('added') + ': ' + b.title); await openBook(b.id); }
    catch (err) { console.error(err); toast(`${t('failed')} ${f.name}${err.message && err.message !== 'empty' ? ' — ' + err.message : ''}`); }
    finally { $('busy').classList.remove('on'); }
  }
}
$('file').onchange = e => { handleFiles([...e.target.files]); e.target.value = ''; };
$('drop').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); } };
['dragover', 'dragenter'].forEach(n => document.addEventListener(n, e => { e.preventDefault(); $('drop').classList.add('drag'); }));
['dragleave', 'drop'].forEach(n => document.addEventListener(n, e => { e.preventDefault(); $('drop').classList.remove('drag'); }));
document.addEventListener('drop', e => { if (e.dataTransfer?.files?.length) handleFiles([...e.dataTransfer.files]); });

document.addEventListener('keydown', e => {
  if (e.target.matches('input,select,textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); toggle(); }
  else if (e.key === 'ArrowRight') jump(idx + 1);
  else if (e.key === 'ArrowLeft') jump(idx - 1);
  else if (e.key === 'PageDown') goChapter(book?.pos.ch + 1);
  else if (e.key === 'PageUp') goChapter(book?.pos.ch - 1);
});
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  try {
    ms.setActionHandler('play', () => !playing && speak());
    ms.setActionHandler('pause', () => playing && toggle());
    ms.setActionHandler('previoustrack', () => jump(idx - 1));
    ms.setActionHandler('nexttrack', () => jump(idx + 1));
  } catch {}
}
window.addEventListener('pagehide', () => synth && synth.cancel());

/* ---------- boot ---------- */
(async () => {
  if (window.pdfjsLib && window.pdfjsWorker) pdfjsLib.GlobalWorkerOptions.workerSrc = '';
  els.rate.value = store.get('rate', 1); $('rateo').textContent = (+els.rate.value).toFixed(1) + '×';
  const saved = (await db.all()) || [];
  saved.sort((a, b) => b.added - a.added);
  const samples = SAMPLES.filter(s => !store.get('hide:' + s.id, false)).map(s => ({ ...s, pos: store.get('pos:' + s.id, { ch: 0, s: 0 }) }));
  books = [...saved, ...samples];
  const last = store.get('last', '');
  book = books.find(b => b.id === last) || books.find(b => b.detected === ui) || books[0] || null;
  if (synth) { fillVoices(); synth.onvoiceschanged = fillVoices; } else toast(t('noSpeech'));
  applyUI();
})();
}
