(function(){
"use strict";

/* ============================================================
   CONSTANTS & UTILITIES
   ============================================================ */
const STORAGE_KEY = 'serialworks-app-data-v2';
const LABEL_PRESETS = { '2x3':{w:2,h:3}, '1x4':{w:1,h:4}, '1x2':{w:1,h:2}, '2x1':{w:2,h:1}, '2x2':{w:2,h:2}, '4x6':{w:4,h:6} };
const PPI_PREVIEW = 130;
const PPI_EXPORT = 300;
const MAX_QTY = 5000;

function padNum(n, len){ return String(Math.max(0, Math.trunc(n))).padStart(len, '0'); }
function rangeKey(prefix, batch){ return prefix.toUpperCase() + '|' + padNum(parseInt(batch||0,10), 3); }
function formatSerial(prefix, batch, num){ return prefix.toUpperCase() + padNum(parseInt(batch||0,10),3) + padNum(num,7); }
function todayStr(){ return new Date().toISOString().slice(0,10); }
function fmtDate(ts){ const d=new Date(ts); return d.toLocaleDateString(undefined,{month:'short',day:'2-digit',year:'numeric'}) + ' · ' + d.toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'}); }
function uid(){ return 'S'+Date.now().toString(36)+Math.random().toString(36).slice(2,7); }
function escapeHtml(s){ return String(s==null?'':s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

function mergeIntervals(list){
  if(!list.length) return [];
  const sorted = list.slice().sort((a,b)=>a[0]-b[0]);
  const out = [sorted[0].slice()];
  for(let i=1;i<sorted.length;i++){
    const cur = sorted[i], last = out[out.length-1];
    if(cur[0] <= last[1]+1){ last[1] = Math.max(last[1], cur[1]); }
    else out.push(cur.slice());
  }
  return out;
}
function addRange(ranges, key, s, e){
  const list = ranges[key] ? ranges[key].slice() : [];
  list.push([s,e]);
  ranges[key] = mergeIntervals(list);
}
function findOverlaps(ranges, key, s, e){
  const list = ranges[key] || [];
  return list.filter(iv => s <= iv[1] && e >= iv[0]);
}
function nextAvailable(ranges, key){
  const list = ranges[key] || [];
  if(!list.length) return 1;
  return list[list.length-1][1] + 1;
}

/* ============================================================
   STORAGE (persistent, per-user)
   Works two ways so history/ranges survive a full close+reopen
   regardless of where this file is opened:
   1) Inside Claude's artifact preview -> uses window.storage
   2) Opened as a standalone .html file in a normal browser -> IndexedDB
   ============================================================ */
const storageAdapter = (function(){
  const hasArtifactStorage = (typeof window.storage === 'object' && window.storage !== null && typeof window.storage.get === 'function' && typeof window.storage.set === 'function');
  if(hasArtifactStorage){
    return {
      mode: 'artifact',
      get: (key) => window.storage.get(key, false),
      set: (key, value) => window.storage.set(key, value, false)
    };
  }
  // IndexedDB fallback for standalone use
  let dbPromise = null;
  function openDb(){
    if(dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject)=>{
      if(!('indexedDB' in window)){ reject(new Error('IndexedDB not available in this browser')); return; }
      const req = indexedDB.open('serialworks-idb', 1);
      req.onupgradeneeded = ()=>{ req.result.createObjectStore('kv'); };
      req.onsuccess = ()=> resolve(req.result);
      req.onerror = ()=> reject(req.error);
    });
    return dbPromise;
  }
  return {
    mode: 'indexeddb',
    get: async (key) => {
      const db = await openDb();
      return new Promise((resolve, reject)=>{
        const tx = db.transaction('kv', 'readonly');
        const req = tx.objectStore('kv').get(key);
        req.onsuccess = ()=> resolve(req.result !== undefined ? { key, value: req.result } : null);
        req.onerror = ()=> reject(req.error);
      });
    },
    set: async (key, value) => {
      const db = await openDb();
      return new Promise((resolve, reject)=>{
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(value, key);
        tx.oncomplete = ()=> resolve({ key, value });
        tx.onerror = ()=> reject(tx.error);
      });
    }
  };
})();

const defaultSettings = {
  prefix:'AAARAP', batch:'001', unit:'in',
  labelPreset:'2x3', customWidth:2, customHeight:3,
  qrMode:'serial', qrTemplate:'{prefix}-{batch}-{serial}',
  barcodeHeightPct:34, showRegistrationMarks:true, showHumanReadable:true,
  fontSizeSerial:14, fontSizeCompany:10,
  companyName:'', companyLogo:'',
  marginIn:0.1,
  printProfile:'thermal', labelsPerRow:3, autoCut:true
};

let state = { settings: Object.assign({}, defaultSettings), sessions: [], ranges: {} };

async function loadState(){
  try{
    const res = await storageAdapter.get(STORAGE_KEY);
    if(res && res.value){
      const parsed = typeof res.value === 'string' ? JSON.parse(res.value) : res.value;
      state.settings = Object.assign({}, defaultSettings, parsed.settings||{});
      state.sessions = parsed.sessions || [];
      state.ranges = parsed.ranges || {};
    }
  }catch(e){ /* no existing key yet — defaults apply */ }
}
let saveTimer = null;
function persist(){
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async ()=>{
    try{ await storageAdapter.set(STORAGE_KEY, JSON.stringify(state)); }
    catch(e){ toast('Could not save to local storage', 'danger'); }
  }, 120);
}

/* ============================================================
   TOASTS
   ============================================================ */
function toast(msg, kind){
  const host = document.getElementById('toastHost');
  const el = document.createElement('div');
  el.className = 'toast' + (kind?(' '+kind):'');
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(()=>{ el.style.opacity='0'; el.style.transition='opacity .3s'; setTimeout(()=>el.remove(),300); }, 3400);
}

/* ============================================================
   LABEL RENDERING
   ============================================================ */
function currentDims(s){
  if(s.labelPreset && LABEL_PRESETS[s.labelPreset]) return LABEL_PRESETS[s.labelPreset];
  return { w: s.customWidth||2, h: s.customHeight||3 };
}
function buildQrText(mode, template, prefix, batch, serialFull, seq){
  if(mode === 'structured') return JSON.stringify({ prefix, batch, serial: serialFull, seq, date: todayStr() });
  if(mode === 'template'){
    return (template||'{serial}')
      .replace(/\{serial\}/g, serialFull).replace(/\{prefix\}/g, prefix)
      .replace(/\{batch\}/g, batch).replace(/\{seq\}/g, seq).replace(/\{date\}/g, todayStr());
  }
  return serialFull;
}
function drawRegMarks(ctx, w, h, m, armLen, color){
  ctx.strokeStyle = color; ctx.lineWidth = Math.max(1, m*0.14);
  [[m,m,1,1],[w-m,m,-1,1]].forEach(([x,y,dx,dy])=>{
    ctx.beginPath(); ctx.moveTo(x, y+armLen*dy); ctx.lineTo(x,y); ctx.lineTo(x+armLen*dx, y); ctx.stroke();
  });
}
function fitMonoFontPx(ctx, text, maxWidth, basePx, minPx){
  let size = basePx;
  ctx.font = '600 ' + size + 'px "JetBrains Mono", monospace';
  while(ctx.measureText(text).width > maxWidth && size > minPx){
    size -= 1;
    ctx.font = '600 ' + size + 'px "JetBrains Mono", monospace';
  }
  return size;
}
function makeBarcodeCanvas(value, heightPx, widthBar){
  if(typeof JsBarcode === 'undefined') throw new Error('JsBarcode library not loaded — check your internet connection and reload.');
  const c = document.createElement('canvas');
  try{
    JsBarcode(c, value, { format:'CODE128', displayValue:false, margin:0, width: widthBar||2, height: heightPx, background:'#ffffff', lineColor:'#111111' });
  }catch(e){
    JsBarcode(c, value.replace(/[^A-Za-z0-9]/g,''), { format:'CODE128', displayValue:false, margin:0, width:widthBar||2, height:heightPx, background:'#fff', lineColor:'#111' });
  }
  return c;
}
function makeQrCanvas(text, size){
  return new Promise((resolve, reject)=>{
    if(typeof QRCode === 'undefined'){ reject(new Error('QRCode library not loaded — check your internet connection and reload.')); return; }
    const c = document.createElement('canvas');
    let settled = false;
    const timer = setTimeout(()=>{ if(!settled){ settled = true; reject(new Error('QR code generation timed out.')); } }, 4000);
    try{
      QRCode.toCanvas(c, text, { width:size, margin:1, color:{dark:'#111111', light:'#ffffff'} }, function(err){
        if(settled) return;
        settled = true; clearTimeout(timer);
        if(err) reject(err); else resolve(c);
      });
    }catch(err){ if(!settled){ settled=true; clearTimeout(timer); reject(err); } }
  });
}

async function renderLabelCanvas(opts){
  const { prefix, batch, serialNum, seq } = opts;
  const settings = opts.settings;
  const ppi = opts.ppi || PPI_PREVIEW;
  const widthIn = opts.widthIn, heightIn = opts.heightIn;
  const w = Math.round(widthIn*ppi), h = Math.round(heightIn*ppi);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0,0,w,h);
  ctx.imageSmoothingEnabled = false; // never let the browser blur/anti-alias barcode bars — crisp edges = scannable

  const serialFull = formatSerial(prefix, batch, serialNum);
  const margin = Math.round((settings.marginIn||0.1) * ppi);
  const usableW = w - margin*2;
  const usableH = h - margin*2;
  const gap = Math.round(margin*0.5);

  if(settings.showRegistrationMarks) drawRegMarks(ctx, w, h, margin*0.65, Math.max(6, margin*0.75), '#2255CC');

  // Render the barcode NATIVELY at a module width chosen to fill the target space —
  // never render small then stretch: stretching resamples/blurs bars and closes up
  // the white gaps between them, which is exactly what makes a printed barcode unscannable.
  // Thermal printers have coarser real-world resolution and can bleed ink, so bars need
  // to be noticeably thicker/more open than a laser printer or screen would require.
  const MIN_MODULE_PX = Math.max(3, ppi * 0.013);   // thick, open bars — safe for thermal print bleed
  const MAX_MODULE_PX = Math.max(MIN_MODULE_PX, ppi * 0.032);
  function renderScannableBarcode(value, targetW, targetH, hardMaxW){
    const unit = makeBarcodeCanvas(value, targetH, 1); // learn module count at 1px/module
    const nativeUnits = Math.max(1, unit.width);
    let modulePx = targetW / nativeUnits;
    modulePx = Math.max(MIN_MODULE_PX, Math.min(MAX_MODULE_PX, modulePx));
    modulePx = Math.max(3, Math.round(modulePx)); // whole pixels only — avoids sub-pixel anti-aliasing blur on bars
    // Never let it exceed the physical label — if even the minimum safe width overflows a tiny
    // label, shrink just enough to fit rather than clipping off the edge.
    if(hardMaxW && nativeUnits*modulePx > hardMaxW){
      modulePx = Math.max(2, Math.floor(hardMaxW / nativeUnits));
    }
    return makeBarcodeCanvas(value, targetH, modulePx);
  }

  // Decide layout: side-by-side only if there's genuinely enough room left for the barcode
  // at a safe thermal-print module width once a small QR is carved out. Otherwise fall back
  // to a full-width stacked layout so the barcode never gets starved for space.
  let horizontal = (widthIn/heightIn) >= 1.3;
  if(horizontal){
    const probeUnits = Math.max(1, makeBarcodeCanvas(serialFull, 10, 1).width);
    const idealMinBarcodeW = probeUnits * MIN_MODULE_PX;
    const roughQr = Math.max(24, Math.round(Math.min(usableH*0.62, usableW*0.20)));
    const roughLeftCol = usableW - roughQr - gap;
    if(idealMinBarcodeW > roughLeftCol) horizontal = false;
  }
  let cursorY = margin;

  if(settings.companyName){
    ctx.fillStyle = '#171A21';
    ctx.font = '700 ' + Math.round(settings.fontSizeCompany * (ppi/72)) + 'px Inter, sans-serif';
    ctx.textBaseline = 'top';
    ctx.fillText(settings.companyName.toUpperCase(), margin, cursorY);
    cursorY += Math.round(settings.fontSizeCompany * (ppi/72)) + Math.round(margin*0.35);
  }

  const qrText = buildQrText(settings.qrMode, settings.qrTemplate, prefix, batch, serialFull, seq);
  const serialFontPx = Math.round(settings.fontSizeSerial * (ppi/72));

  if(horizontal){
    // Side-by-side: wide, crisp barcode on the left; a deliberately small QR on the right
    const contentH = usableH - (cursorY - margin);
    const qrSize = Math.max(24, Math.round(Math.min(contentH*0.87, usableW*0.42)));
    const qrCanvas = await makeQrCanvas(qrText, Math.round(qrSize*2)); // render hi-res, downscale for crispness
    const leftColW = Math.max(40, usableW - qrSize - gap);

    const fittedFontPx = settings.showHumanReadable ? fitMonoFontPx(ctx, serialFull, leftColW*0.96, serialFontPx, 7) : 0;
    const barH = Math.max(24, settings.showHumanReadable ? Math.round(contentH - fittedFontPx - gap*0.6) : Math.round(contentH));
    const barCanvas = renderScannableBarcode(serialFull, leftColW*0.86, barH, leftColW);
    const bw = barCanvas.width, bh = barCanvas.height;
    const bx = margin + Math.max(0, (leftColW - bw)/2);
    const by = cursorY;
    ctx.drawImage(barCanvas, bx, by, bw, bh);
    if(settings.showHumanReadable){
      ctx.fillStyle = '#171A21';
      ctx.font = '600 ' + fittedFontPx + 'px "JetBrains Mono", monospace';
      ctx.textAlign = 'center'; ctx.textBaseline='top';
      ctx.fillText(serialFull, margin + leftColW/2, by + bh + Math.round(gap*0.4));
      ctx.textAlign='left';
    }
    const qx = w - margin - qrSize;
    const qy = margin + (usableH - qrSize)/2;
    ctx.drawImage(qrCanvas, qx, qy, qrSize, qrSize);
  } else {
    // Stacked: wide, crisp barcode spanning most of the label; a deliberately small QR beneath the serial text
    const remainingH = usableH - (cursorY - margin);
    const barH = Math.max(30, Math.round(remainingH * (settings.barcodeHeightPct||34)/100));
    const barCanvas = renderScannableBarcode(serialFull, usableW*0.86, barH, usableW);
    const bw = barCanvas.width, bh = barCanvas.height;
    const bx = margin + Math.max(0, (usableW - bw)/2);
    ctx.drawImage(barCanvas, bx, cursorY, bw, bh);
    let ty = cursorY + bh + Math.round(gap*0.6);
    if(settings.showHumanReadable){
      const fittedFontPx = fitMonoFontPx(ctx, serialFull, usableW*0.96, serialFontPx, 7);
      ctx.fillStyle = '#171A21';
      ctx.font = '600 ' + fittedFontPx + 'px "JetBrains Mono", monospace';
      ctx.textAlign='center'; ctx.textBaseline='top';
      ctx.fillText(serialFull, w/2, ty);
      ctx.textAlign='left';
      ty += fittedFontPx + Math.round(gap*0.6);
    }
    const spaceLeftH = Math.max(30, h - margin - ty);
    const qrSize = Math.max(24, Math.round(Math.min(usableW*0.64, spaceLeftH*0.87)));
    const qrCanvas = await makeQrCanvas(qrText, Math.round(qrSize*2));
    const qx = (w - qrSize)/2;
    const qy = ty + Math.max(0, (h - margin - ty - qrSize)/2);
    ctx.drawImage(qrCanvas, qx, qy, qrSize, qrSize);
  }
  return { canvas, serialFull };
}

/* ============================================================
   VIEW ROUTING
   ============================================================ */
const titles = {
  dashboard: ['Dashboard','Overview of serialization activity'],
  generate: ['Generate labels','Create a new serialized batch — outputs a ready-to-print PDF'],
  history: ['History','Every generation session, permanently logged'],
  settings: ['Settings','Defaults, layout and print preferences']
};
function showView(name){
  document.querySelectorAll('.view').forEach(v=>v.classList.remove('active'));
  document.getElementById('view-'+name).classList.add('active');
  document.querySelectorAll('.nav-item').forEach(n=>n.classList.toggle('active', n.dataset.view===name));
  document.getElementById('pageTitle').textContent = titles[name][0];
  document.getElementById('pageSub').textContent = titles[name][1];
  document.getElementById('sidebar').classList.remove('open');
  if(name==='dashboard') renderDashboard();
  if(name==='history') renderHistory();
  if(name==='settings') renderSettingsForm();
}
document.getElementById('navList').addEventListener('click', (e)=>{
  const item = e.target.closest('.nav-item'); if(!item) return;
  showView(item.dataset.view);
});
document.querySelectorAll('[data-goto]').forEach(b=>b.addEventListener('click',()=>showView(b.dataset.goto)));
document.getElementById('menuBtn').addEventListener('click', ()=>document.getElementById('sidebar').classList.toggle('open'));

/* ============================================================
   DASHBOARD
   ============================================================ */
function statCardHtml(label, value, sub, accent){
  return '<div class="stat-card'+(accent?' accent':'')+'"><div class="stat-label">'+label+'</div><div class="stat-value">'+value+'</div>'+(sub?'<div class="stat-sub">'+sub+'</div>':'')+'</div>';
}
function renderDashboard(){
  const sessions = state.sessions;
  const totalLabels = sessions.reduce((a,s)=>a+s.qty,0);
  const batchKeys = new Set(sessions.map(s=>rangeKey(s.prefix,s.batch)));
  const today = todayStr();
  const todayCount = sessions.filter(s=>s.ts.slice(0,10)===today).reduce((a,s)=>a+s.qty,0);
  const last = sessions.length ? sessions[sessions.length-1] : null;
  const lastSerial = last ? formatSerial(last.prefix,last.batch,last.endSerial) : '—';
  const lastBatch = last ? (last.prefix.toUpperCase()+' / '+padNum(parseInt(last.batch,10),3)) : '—';
  let nextSerialStr = '—';
  if(last){
    const key = rangeKey(last.prefix,last.batch);
    nextSerialStr = formatSerial(last.prefix,last.batch,nextAvailable(state.ranges,key));
  }
  document.getElementById('sideNextSerial').textContent = nextSerialStr;

  document.getElementById('statGrid').innerHTML =
    statCardHtml('Total labels generated', totalLabels.toLocaleString()) +
    statCardHtml('Total batches', batchKeys.size.toLocaleString()) +
    statCardHtml('Labels generated today', todayCount.toLocaleString()) +
    statCardHtml('Last generated serial', lastSerial) +
    statCardHtml('Last batch', lastBatch) +
    statCardHtml('Next available serial', nextSerialStr, null, true);

  const days = [];
  for(let i=13;i>=0;i--){ const d=new Date(); d.setDate(d.getDate()-i); days.push(d.toISOString().slice(0,10)); }
  const counts = days.map(d => sessions.filter(s=>s.ts.slice(0,10)===d).reduce((a,s)=>a+s.qty,0));
  const max = Math.max(1, ...counts);
  document.getElementById('chartBars').innerHTML = counts.map(c=>{
    const pct = Math.round((c/max)*100);
    return '<div class="bar" style="height:'+Math.max(pct,2)+'%">'+(c>0?'<span>'+c+'</span>':'')+'</div>';
  }).join('');
  document.getElementById('chartX').innerHTML = days.map((d,i)=> (i%2===0? '<div>'+d.slice(5)+'</div>' : '<div></div>')).join('');

  const recent = sessions.slice(-6).reverse();
  document.getElementById('recentSessions').innerHTML = recent.length ? recent.map(s=>{
    return '<div style="display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-bottom:1px solid var(--border);font-size:12.5px;">' +
      '<div><div class="mono-cell" style="font-weight:700;">'+formatSerial(s.prefix,s.batch,s.startSerial)+'</div><div style="color:var(--ink-faint);font-size:11px;">'+fmtDate(s.ts)+'</div></div>' +
      '<span class="pill">'+s.qty+' labels</span></div>';
  }).join('') : '<div class="empty-state"><div class="big">No activity yet</div><div>Generate your first batch to populate the dashboard.</div></div>';
}

/* ============================================================
   GENERATE VIEW STATE
   ============================================================ */
let gen = { size: '2x3', qr: 'serial', pendingLabels: null, pendingMeta: null };

function initGenerateForm(){
  document.getElementById('fPrefix').value = state.settings.prefix;
  document.getElementById('fBatch').value = state.settings.batch;
  gen.size = state.settings.labelPreset;
  gen.qr = state.settings.qrMode;
  document.getElementById('fQrTemplate').value = state.settings.qrTemplate;
  document.getElementById('fCustomW').value = state.settings.customWidth;
  document.getElementById('fCustomH').value = state.settings.customHeight;
  syncStartSerialSuggestion();
  syncChips();
  updatePreview();
}
function syncChips(){
  document.querySelectorAll('#sizeChips .chip').forEach(c=>{ if(c.dataset.size===gen.size){c.classList.add('active','accent');} else {c.classList.remove('active','accent');} });
  document.querySelectorAll('#qrChips .chip').forEach(c=>{ if(c.dataset.qr===gen.qr){c.classList.add('active','accent');} else {c.classList.remove('active','accent');} });
  document.getElementById('customSizeRow').style.display = gen.size==='custom' ? 'grid' : 'none';
  document.getElementById('qrTemplateRow').style.display = gen.qr==='template' ? 'block' : 'none';
}
document.getElementById('sizeChips').addEventListener('click', (e)=>{ const c=e.target.closest('.chip'); if(!c) return; gen.size=c.dataset.size; syncChips(); updatePreview(); });
document.getElementById('qrChips').addEventListener('click', (e)=>{ const c=e.target.closest('.chip'); if(!c) return; gen.qr=c.dataset.qr; syncChips(); updatePreview(); });
['fPrefix','fBatch','fStart','fQty','fCustomW','fCustomH','fQrTemplate'].forEach(id=>{
  document.getElementById(id).addEventListener('input', ()=>{ clearValidationBanner(); updatePreview(); });
});
function debounce(fn, ms){ let t; return (...a)=>{ clearTimeout(t); t=setTimeout(()=>fn(...a), ms); }; }

function getFormDims(){
  if(gen.size==='custom') return { w: parseFloat(document.getElementById('fCustomW').value)||2, h: parseFloat(document.getElementById('fCustomH').value)||3 };
  return LABEL_PRESETS[gen.size];
}
function getFormSettingsSnapshot(){
  return Object.assign({}, state.settings, {
    labelPreset: gen.size, qrMode: gen.qr,
    qrTemplate: document.getElementById('fQrTemplate').value || '{serial}'
  });
}
function syncStartSerialSuggestion(){
  const prefix = document.getElementById('fPrefix').value.trim().toUpperCase() || 'AAARAP';
  const batch = document.getElementById('fBatch').value.trim() || '001';
  const key = rangeKey(prefix, batch);
  const next = nextAvailable(state.ranges, key);
  document.getElementById('fStart').value = padNum(next, 7);
}

let previewTimer = null;
function updatePreview(){
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async ()=>{
    try{
      const prefix = (document.getElementById('fPrefix').value.trim()||'AAARAP').toUpperCase();
      const batch = document.getElementById('fBatch').value.trim()||'001';
      const start = parseInt(document.getElementById('fStart').value||'1',10);
      const dims = getFormDims();
      const settings = getFormSettingsSnapshot();
      const { canvas, serialFull } = await renderLabelCanvas({ prefix, batch, serialNum:start, seq:1, widthIn:dims.w, heightIn:dims.h, ppi:PPI_PREVIEW, settings });
      const preview = document.getElementById('previewCanvas');
      preview.width = canvas.width; preview.height = canvas.height;
      preview.getContext('2d').drawImage(canvas,0,0);
      document.getElementById('peelTag').textContent = serialFull;
    }catch(err){ console.warn('Preview render failed:', err); }
  }, 80);
}

function clearValidationBanner(){ document.getElementById('validationSlot').innerHTML=''; }
function showOverlapBanner(overlaps, prefix, batch, key){
  const suggested = nextAvailable(state.ranges, key);
  const list = overlaps.map(iv => formatSerial(prefix,batch,iv[0]) + '–' + formatSerial(prefix,batch,iv[1])).join(', ');
  document.getElementById('validationSlot').innerHTML =
    '<div class="banner banner-danger">' +
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 9v4M12 17h.01M10.3 3.9L2 19h20L13.7 3.9a2 2 0 00-3.4 0z"/></svg>' +
      '<div><div><b>Duplicate range detected.</b> Already used: <b>'+escapeHtml(list)+'</b></div>' +
      '<div class="banner-actions">' +
        '<button class="btn btn-dark btn-sm" id="btnAutoContinue">Auto-continue from '+formatSerial(prefix,batch,suggested)+'</button>' +
        '<button class="btn btn-ghost btn-sm" id="btnDismissWarn">Adjust manually</button>' +
      '</div></div></div>';
  document.getElementById('btnAutoContinue').addEventListener('click', ()=>{
    document.getElementById('fStart').value = padNum(suggested, 7);
    clearValidationBanner(); updatePreview();
    toast('Starting serial updated to next available value');
  });
  document.getElementById('btnDismissWarn').addEventListener('click', clearValidationBanner);
}
function showOkBanner(rangeStr){
  document.getElementById('validationSlot').innerHTML =
    '<div class="banner banner-ok"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6L9 17l-5-5"/></svg>' +
    '<div>Range available — <b>'+escapeHtml(rangeStr)+'</b>. No duplicates found. Building your PDF…</div></div>';
}

document.getElementById('btnValidateGenerate').addEventListener('click', validateAndGenerate);
document.getElementById('btnResetForm').addEventListener('click', ()=>{
  initGenerateForm(); clearValidationBanner();
  document.getElementById('batchResultCard').style.display='none';
  document.getElementById('progressSlot').innerHTML='';
});

async function validateAndGenerate(){
  const prefix = (document.getElementById('fPrefix').value.trim()||'AAARAP').toUpperCase();
  const batch = padNum(parseInt(document.getElementById('fBatch').value||'1',10),3);
  const start = parseInt(document.getElementById('fStart').value||'1',10);
  const qty = Math.max(1, Math.min(MAX_QTY, parseInt(document.getElementById('fQty').value||'1',10)));
  const end = start + qty - 1;
  const key = rangeKey(prefix, batch);

  const overlaps = findOverlaps(state.ranges, key, start, end);
  if(overlaps.length){ showOverlapBanner(overlaps, prefix, batch, key); return; }

  clearValidationBanner();
  showOkBanner(formatSerial(prefix,batch,start)+' – '+formatSerial(prefix,batch,end));
  await runGeneration(prefix, batch, start, qty);
}

async function runGeneration(prefix, batch, start, qty){
  const dims = getFormDims();
  const settings = getFormSettingsSnapshot();
  const notes = document.getElementById('fNotes').value.trim();
  const btn = document.getElementById('btnValidateGenerate');
  btn.disabled = true;

  document.getElementById('progressSlot').innerHTML = '<div class="progress-bar"><div id="progFill"></div></div><div class="hint" id="progLabel">Rendering labels…</div>';
  const progFill = document.getElementById('progFill');
  const progLabel = document.getElementById('progLabel');

  const canvases = [];
  try{
    if(typeof JsBarcode === 'undefined' || typeof QRCode === 'undefined' || typeof window.jspdf === 'undefined'){
      throw new Error('Required libraries have not finished loading. Check your internet connection and reload the page.');
    }
    for(let i=0;i<qty;i++){
      const serialNum = start + i;
      let result;
      try{
        result = await renderLabelCanvas({ prefix, batch, serialNum, seq:i+1, widthIn:dims.w, heightIn:dims.h, ppi:PPI_EXPORT, settings });
      }catch(labelErr){
        throw new Error('Failed while rendering label '+(i+1)+' of '+qty+': '+labelErr.message);
      }
      canvases.push({ canvas: result.canvas, serialFull: result.serialFull, serialNum });
      if(i % 5 === 0 || i===qty-1){
        const pct = Math.round(((i+1)/qty)*100);
        progFill.style.width = pct+'%';
        progLabel.textContent = 'Rendering labels… '+(i+1)+' / '+qty;
        await new Promise(r=>setTimeout(r,0));
      }
    }

    progLabel.textContent = 'Building PDF…';
    await new Promise(r=>setTimeout(r,0));

    const end = start+qty-1;
    const session = {
      id: uid(), ts: new Date().toISOString(), prefix, batch,
      startSerial: start, endSerial: end, qty, notes,
      widthIn: dims.w, heightIn: dims.h, settingsSnapshot: settings
    };

    buildAndDownloadPdf(canvases, session);

    state.sessions.push(session);
    addRange(state.ranges, rangeKey(prefix,batch), start, end);
    persist();

    document.getElementById('progressSlot').innerHTML = '';
    btn.disabled = false;

    gen.pendingLabels = canvases;
    gen.pendingMeta = session;
    renderBatchResult(canvases, session);
    syncStartSerialSuggestion();
    toast(qty+' labels rendered · PDF downloaded · '+formatSerial(prefix,batch,start)+' → '+formatSerial(prefix,batch,end), 'ok');

  }catch(err){
    document.getElementById('progressSlot').innerHTML = '';
    btn.disabled = false;
    toast(err.message || 'Label generation failed. Please try again.', 'danger');
    document.getElementById('validationSlot').innerHTML =
      '<div class="banner banner-danger"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 9v4M12 17h.01M10.3 3.9L2 19h20L13.7 3.9a2 2 0 00-3.4 0z"/></svg>'+
      '<div>'+escapeHtml(err.message || 'Something went wrong while rendering labels.')+'</div></div>';
  }
}

function renderBatchResult(canvases, session){
  document.getElementById('batchResultCard').style.display = 'block';
  document.getElementById('batchResultSummary').textContent =
    formatSerial(session.prefix,session.batch,session.startSerial) + ' → ' + formatSerial(session.prefix,session.batch,session.endSerial) +
    ' · ' + session.qty + ' labels · ' + session.widthIn + '×' + session.heightIn + ' in, one barcode per page';
  const grid = document.getElementById('thumbGrid');
  const showCount = Math.min(canvases.length, 24);
  let html = '';
  for(let i=0;i<showCount;i++) html += '<div class="thumb"><img src="'+canvases[i].canvas.toDataURL('image/png')+'"><div class="lab">'+canvases[i].serialFull+'</div></div>';
  if(canvases.length > showCount) html += '<div class="thumb-more">+'+(canvases.length-showCount)+' more</div>';
  grid.innerHTML = html;
}

/* ============================================================
   PDF — the panel's primary output: one barcode label per page
   ============================================================ */
function buildAndDownloadPdf(canvases, session){
  const { jsPDF } = window.jspdf;
  const w = session.widthIn, h = session.heightIn;
  // jsPDF defaults to portrait and will silently swap width/height to force
  // that shape unless we tell it explicitly which orientation this label is.
  const orientation = w >= h ? 'l' : 'p';
  const doc = new jsPDF({ unit:'in', orientation, format:[w,h] });
  canvases.forEach((c,i)=>{
    if(i>0) doc.addPage([w,h], orientation);
    doc.addImage(c.canvas.toDataURL('image/png'), 'PNG', 0, 0, w, h);
  });
  doc.save(session.prefix+session.batch+'_'+session.qty+'labels.pdf');
}
document.getElementById('btnDownloadPdfAgain').addEventListener('click', ()=>{
  if(!gen.pendingLabels || !gen.pendingMeta) return;
  buildAndDownloadPdf(gen.pendingLabels, gen.pendingMeta);
  toast('PDF downloaded again');
});
document.getElementById('btnExportCsv').addEventListener('click', ()=>{ if(gen.pendingMeta) exportCsv(gen.pendingMeta); });
document.getElementById('btnPrintBatch').addEventListener('click', ()=>{ if(gen.pendingLabels) printLabels(gen.pendingLabels, gen.pendingMeta); });

function printLabels(canvases, session){
  const profile = state.settings.printProfile;
  const w = session.widthIn, h = session.heightIn;
  const win = window.open('', '_blank', 'width=900,height=700');
  if(!win){ toast('Please allow pop-ups to print', 'danger'); return; }
  const perRow = state.settings.labelsPerRow || 3;
  let pageCss, bodyHtml;
  if(profile === 'thermal'){
    pageCss = '@page{ size:'+w+'in '+h+'in; margin:0; } body{margin:0;} .lbl{width:'+w+'in;height:'+h+'in;page-break-after:always;} img{width:100%;height:100%;display:block;}';
    bodyHtml = canvases.map(c=>'<div class="lbl"><img src="'+c.canvas.toDataURL('image/png')+'"></div>').join('');
  } else {
    pageCss = '@page{ size:letter; margin:0.3in; } body{margin:0;} .sheet{display:flex;flex-wrap:wrap;gap:0.15in;} .lbl{width:'+w+'in;height:'+h+'in;box-sizing:border-box;padding:0.05in;flex:0 0 '+ (100/perRow) +'%;} img{width:100%;height:100%;display:block;}';
    bodyHtml = '<div class="sheet">'+canvases.map(c=>'<div class="lbl"><img src="'+c.canvas.toDataURL('image/png')+'"></div>').join('')+'</div>';
  }
  win.document.write('<!DOCTYPE html><html><head><title>Print labels</title><style>'+pageCss+'</style></head><body>'+bodyHtml+'</body></html>');
  win.document.close();
  win.onload = ()=> setTimeout(()=>win.print(), 350);
  setTimeout(()=>{ try{ win.print(); }catch(e){} }, 600);
}

function exportCsv(session){
  const rows = [['Serial','Prefix','Batch','SequenceNumber','GeneratedAt','Notes']];
  for(let i=0;i<session.qty;i++){
    const num = session.startSerial + i;
    rows.push([formatSerial(session.prefix,session.batch,num), session.prefix, session.batch, i+1, session.ts, session.notes||'']);
  }
  const csv = rows.map(r=>r.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\n');
  const blob = new Blob([csv], {type:'text/csv'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = session.prefix+session.batch+'_serials.csv';
  a.click();
  toast('CSV exported');
}

/* ============================================================
   HISTORY VIEW
   ============================================================ */
function populatePrefixFilter(){
  const sel = document.getElementById('histFilterPrefix');
  const cur = sel.value;
  const prefixes = Array.from(new Set(state.sessions.map(s=>s.prefix))).sort();
  sel.innerHTML = '<option value="">All prefixes</option>' + prefixes.map(p=>'<option value="'+p+'">'+p+'</option>').join('');
  sel.value = cur;
}
function renderHistory(){
  populatePrefixFilter();
  const q = document.getElementById('histSearch').value.trim().toLowerCase();
  const prefixFilter = document.getElementById('histFilterPrefix').value;
  const sortMode = document.getElementById('histSort').value;

  let rows = state.sessions.slice();
  if(prefixFilter) rows = rows.filter(s=>s.prefix===prefixFilter);
  if(q){
    rows = rows.filter(s=>{
      const startS = formatSerial(s.prefix,s.batch,s.startSerial).toLowerCase();
      const endS = formatSerial(s.prefix,s.batch,s.endSerial).toLowerCase();
      return startS.includes(q) || endS.includes(q) || s.prefix.toLowerCase().includes(q) || s.batch.includes(q) || (s.notes||'').toLowerCase().includes(q);
    });
  }
  rows.sort((a,b)=>{
    if(sortMode==='ts_desc') return new Date(b.ts)-new Date(a.ts);
    if(sortMode==='ts_asc') return new Date(a.ts)-new Date(b.ts);
    if(sortMode==='qty_desc') return b.qty-a.qty;
    if(sortMode==='qty_asc') return a.qty-b.qty;
    return 0;
  });

  const tbody = document.getElementById('histBody');
  document.getElementById('histEmpty').style.display = rows.length ? 'none' : 'block';
  tbody.innerHTML = rows.map(s=>{
    return '<tr data-id="'+s.id+'">' +
      '<td>'+fmtDate(s.ts)+'</td>' +
      '<td class="mono-cell">'+escapeHtml(s.prefix)+'</td>' +
      '<td class="mono-cell">'+escapeHtml(s.batch)+'</td>' +
      '<td class="mono-cell">'+formatSerial(s.prefix,s.batch,s.startSerial)+'</td>' +
      '<td class="mono-cell">'+formatSerial(s.prefix,s.batch,s.endSerial)+'</td>' +
      '<td><span class="pill">'+s.qty+'</span></td>' +
      '<td>'+escapeHtml(s.notes||'—')+'</td>' +
      '<td><div style="display:flex;gap:6px;">' +
        '<button class="btn btn-ghost btn-sm" data-act="pdf" data-id="'+s.id+'">PDF</button>' +
        '<button class="btn btn-ghost btn-sm" data-act="csv" data-id="'+s.id+'">CSV</button>' +
        '<button class="btn btn-danger btn-sm" data-act="delete" data-id="'+s.id+'">Delete</button>' +
      '</div></td></tr>';
  }).join('');
}
['histSearch','histFilterPrefix','histSort'].forEach(id=>{
  document.getElementById(id).addEventListener('input', renderHistory);
  document.getElementById(id).addEventListener('change', renderHistory);
});

document.getElementById('histBody').addEventListener('click', async (e)=>{
  const btn = e.target.closest('button[data-act]'); if(!btn) return;
  const id = btn.dataset.id;
  const session = state.sessions.find(s=>s.id===id);
  if(!session) return;

  if(btn.dataset.act === 'pdf'){
    btn.disabled = true; const original = btn.textContent; btn.textContent = 'Building…';
    try{
      const canvases = [];
      for(let i=0;i<session.qty;i++){
        const num = session.startSerial+i;
        const { canvas, serialFull } = await renderLabelCanvas({
          prefix:session.prefix, batch:session.batch, serialNum:num, seq:i+1,
          widthIn:session.widthIn, heightIn:session.heightIn, ppi:PPI_EXPORT,
          settings: session.settingsSnapshot || state.settings
        });
        canvases.push({canvas, serialFull, serialNum:num});
      }
      buildAndDownloadPdf(canvases, session);
      toast('PDF re-generated and downloaded', 'ok');
    }catch(err){
      toast('Could not rebuild PDF: '+err.message, 'danger');
    }finally{
      btn.disabled = false; btn.textContent = original;
    }
  }
  if(btn.dataset.act === 'csv'){ exportCsv(session); }
  if(btn.dataset.act === 'delete'){
    openModal('Delete history record?',
      'This removes the record from your history log only. The serial range '+formatSerial(session.prefix,session.batch,session.startSerial)+'–'+formatSerial(session.prefix,session.batch,session.endSerial)+' stays permanently reserved to guarantee no duplicates are ever produced.',
      ()=>{ state.sessions = state.sessions.filter(s=>s.id!==id); persist(); renderHistory(); toast('History record deleted'); });
  }
});

/* ============================================================
   MODAL
   ============================================================ */
function openModal(title, body, onConfirm){
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('modalBody').textContent = body;
  document.getElementById('modalOverlay').classList.add('show');
  const confirmBtn = document.getElementById('modalConfirm');
  const newBtn = confirmBtn.cloneNode(true);
  confirmBtn.parentNode.replaceChild(newBtn, confirmBtn);
  newBtn.addEventListener('click', ()=>{ closeModal(); onConfirm(); });
}
function closeModal(){ document.getElementById('modalOverlay').classList.remove('show'); }
document.getElementById('modalCancel').addEventListener('click', closeModal);
document.getElementById('modalOverlay').addEventListener('click', (e)=>{ if(e.target.id==='modalOverlay') closeModal(); });

/* ============================================================
   SETTINGS VIEW
   ============================================================ */
function renderSettingsForm(){
  const s = state.settings;
  document.getElementById('sPrefix').value = s.prefix;
  document.getElementById('sBatch').value = s.batch;
  document.getElementById('sUnit').value = s.unit;
  document.getElementById('sCompany').value = s.companyName;
  document.getElementById('sDefaultSize').value = s.labelPreset;
  document.getElementById('sMargin').value = s.marginIn;
  document.getElementById('sBarcodeH').value = s.barcodeHeightPct;
  document.getElementById('sFontSerial').value = s.fontSizeSerial;
  document.getElementById('sFontCompany').value = s.fontSizeCompany;
  document.getElementById('sQrMode').value = s.qrMode;
  document.getElementById('sQrTemplate').value = s.qrTemplate;
  document.getElementById('sShowHR').checked = s.showHumanReadable;
  document.getElementById('sShowReg').checked = s.showRegistrationMarks;
  document.getElementById('sPrintProfile').value = s.printProfile;
  document.getElementById('sLabelsPerRow').value = s.labelsPerRow;
  document.getElementById('sAutoCut').checked = s.autoCut;
  const logoImg = document.getElementById('sLogoPreview');
  if(s.companyLogo){ logoImg.src = s.companyLogo; logoImg.style.display='block'; } else { logoImg.style.display='none'; }
}
document.getElementById('sLogoFile').addEventListener('change', (e)=>{
  const file = e.target.files[0]; if(!file) return;
  const reader = new FileReader();
  reader.onload = ()=>{
    state.settings.companyLogo = reader.result;
    document.getElementById('sLogoPreview').src = reader.result;
    document.getElementById('sLogoPreview').style.display='block';
  };
  reader.readAsDataURL(file);
});
document.getElementById('btnSaveSettings').addEventListener('click', ()=>{
  const s = state.settings;
  s.prefix = (document.getElementById('sPrefix').value.trim()||'AAARAP').toUpperCase();
  s.batch = padNum(parseInt(document.getElementById('sBatch').value||'1',10),3);
  s.unit = document.getElementById('sUnit').value;
  s.companyName = document.getElementById('sCompany').value.trim();
  s.labelPreset = document.getElementById('sDefaultSize').value;
  s.marginIn = parseFloat(document.getElementById('sMargin').value)||0.1;
  s.barcodeHeightPct = parseInt(document.getElementById('sBarcodeH').value)||34;
  s.fontSizeSerial = parseInt(document.getElementById('sFontSerial').value)||14;
  s.fontSizeCompany = parseInt(document.getElementById('sFontCompany').value)||10;
  s.qrMode = document.getElementById('sQrMode').value;
  s.qrTemplate = document.getElementById('sQrTemplate').value || '{serial}';
  s.showHumanReadable = document.getElementById('sShowHR').checked;
  s.showRegistrationMarks = document.getElementById('sShowReg').checked;
  s.printProfile = document.getElementById('sPrintProfile').value;
  s.labelsPerRow = parseInt(document.getElementById('sLabelsPerRow').value)||3;
  s.autoCut = document.getElementById('sAutoCut').checked;
  persist();
  toast('Settings saved', 'ok');
  initGenerateForm();
});
document.getElementById('btnResetSettings').addEventListener('click', ()=>{
  openModal('Reset settings?','This restores all settings to factory defaults. Your history and reserved serial ranges are not affected.', ()=>{
    state.settings = Object.assign({}, defaultSettings);
    persist(); renderSettingsForm(); initGenerateForm();
    toast('Settings reset to defaults');
  });
});

/* ============================================================
   BOOT
   ============================================================ */
async function boot(){
  await loadState();
  initGenerateForm();
  renderDashboard();
  checkDependencies();
}
function checkDependencies(){
  const missing = [];
  if(typeof JsBarcode === 'undefined') missing.push('JsBarcode (barcode rendering)');
  if(typeof QRCode === 'undefined') missing.push('QRCode (QR rendering)');
  if(typeof window.jspdf === 'undefined') missing.push('jsPDF (PDF export)');
  if(typeof JSZip === 'undefined') missing.push('JSZip (utility)');
  if(missing.length){
    const el = document.createElement('div');
    el.className = 'banner banner-danger';
    el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 9v4M12 17h.01M10.3 3.9L2 19h20L13.7 3.9a2 2 0 00-3.4 0z"/></svg>'+
      '<div><b>Some required libraries failed to load: '+escapeHtml(missing.join(', '))+'.</b> This is usually caused by no internet connection, or a content/ad blocker blocking cdnjs.cloudflare.com. Fix that and reload the page — otherwise "Validate &amp; generate PDF" will not be able to finish.</div>';
    document.getElementById('contentRoot').prepend(el);
  }
}
boot();

})();
