// Volley: gedeelde code voor bewaren, kiezen en afspelen.
// Het geheugen is een Google-blad achter een Apps Script (zie apps-script/Code.gs).
// Met de koppeling "demo" werkt alles met voorbeeldfilmpjes in deze browser.

const V = (() => {
  const opslag = (k, v) => {
    try {
      if (v === undefined) return localStorage.getItem(k);
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch (e) { /* privévenster of geblokkeerd: dan maar zonder */ }
    return null;
  };
  const leesJson = (k, standaard) => { try { return JSON.parse(opslag(k)) ?? standaard; } catch (e) { return standaard; } };

  const instelling = () => ({ api: opslag('volley.api'), k: opslag('volley.k') });
  const gekoppeld = () => !!instelling().api;
  const isDemo = () => instelling().api === 'demo';

  function koppel(api, k) { opslag('volley.api', api); opslag('volley.k', k || ''); }

  // ---- links herkennen (zelfde regels als in het script) ----

  function zoekLink(s) {
    const m = String(s || '').match(/https?:\/\/[^\s"'<>]+/);
    return m ? m[0].replace(/[).,!?]+$/, '') : '';
  }

  function herken(link) {
    let m;
    if (/instagram\.com/i.test(link)) {
      m = link.match(/instagram\.com\/(?:[A-Za-z0-9._]+\/)?(reels?|p|tv)\/([A-Za-z0-9_-]+)/i);
      if (m) {
        const soort = m[1].toLowerCase() === 'p' ? 'p' : 'reel';
        return { bron: 'instagram', embed: soort + '/' + m[2], link: `https://www.instagram.com/${soort}/${m[2]}/` };
      }
      return { bron: 'instagram', embed: '', link };
    }
    if (/tiktok\.com/i.test(link)) {
      m = link.match(/\/video\/(\d+)/);
      const maker = (link.match(/tiktok\.com\/@([A-Za-z0-9._]+)/) || [])[1];
      return { bron: 'tiktok', embed: m ? m[1] : '', link: link.split('?')[0], maker: maker ? '@' + maker : '' };
    }
    m = link.match(/(?:youtube\.com\/(?:shorts\/|watch\?v=|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/i);
    if (m) return { bron: 'youtube', embed: m[1], link: 'https://youtu.be/' + m[1], beeld: `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg` };
    if (/(facebook\.com|fb\.watch)/i.test(link)) return { bron: 'facebook', embed: '', link: link.split('?')[0] };
    return { bron: 'link', embed: '', link };
  }

  // Oudere filmpjes van Facebook staan nog als "link" in het blad.
  const bronVan = f => (f.bron === 'link' && /(facebook\.com|fb\.watch)/i.test(f.link || '')) ? 'facebook' : f.bron;

  // Het adres van de speler die het filmpje rechtstreeks van Instagram, TikTok of YouTube toont.
  function speler(f, { auto = true } = {}) {
    if (!f || !f.embed) return null;
    if (f.bron === 'tiktok') {
      return `https://www.tiktok.com/player/v1/${f.embed}?loop=1&autoplay=${auto ? 1 : 0}&muted=1&music_info=0&description=0&rel=0&native_context_menu=0&closed_caption=0`;
    }
    if (f.bron === 'instagram') return `https://www.instagram.com/${f.embed}/embed/`;
    if (f.bron === 'youtube') {
      return `https://www.youtube-nocookie.com/embed/${f.embed}?autoplay=${auto ? 1 : 0}&mute=1&loop=1&playlist=${f.embed}&playsinline=1&rel=0&modestbranding=1`;
    }
    return null;
  }

  const bronNaam = { instagram: 'Instagram', tiktok: 'TikTok', youtube: 'YouTube', facebook: 'Facebook', link: 'Link' };

  // ---- de eigen kopie van een filmpje ----
  // Het script geeft de kopie (een klein mp4-bestand) alleen met Barts sleutel.
  // Wat binnen is, blijft op dit toestel bewaard (IndexedDB), zodat het ook zonder internet speelt.

  const kast = (() => {
    let db = null;
    const open = () => db || (db = new Promise((ok, nok) => {
      const r = indexedDB.open('volley', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kopie');
      r.onsuccess = () => ok(r.result);
      r.onerror = () => nok(r.error);
    }));
    const doe = async (modus, fn) => {
      const d = await open();
      return new Promise((ok, nok) => {
        const t = d.transaction('kopie', modus);
        const req = fn(t.objectStore('kopie'));
        t.oncomplete = () => ok(req ? req.result : undefined);
        t.onerror = () => nok(t.error);
        t.onabort = () => nok(t.error);
      });
    };
    return {
      lees: k => doe('readonly', s => s.get(k)).catch(() => null),
      zet: (k, v) => doe('readwrite', s => s.put(v, k)).catch(() => null),
      sleutels: () => doe('readonly', s => s.getAllKeys()).catch(() => [])
    };
  })();

  const adressen = {};   // id -> blob-adres, zolang de pagina openstaat
  const bezig = {};      // id -> belofte, zodat we niets twee keer ophalen
  const rij = [];        // wat nog moet binnenkomen
  let lopend = 0;
  const TEGELIJK = 3;

  function volgende() {
    while (lopend < TEGELIJK && rij.length) {
      const taak = rij.shift();
      lopend++;
      taak().finally(() => { lopend--; volgende(); });
    }
  }

  function b64NaarBlob(b64, type) {
    const s = atob(b64);
    const a = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i);
    return new Blob([a], { type: type || 'video/mp4' });
  }

  // Geeft een adres om de kopie af te spelen, of null als er (nog) geen is.
  function kopie(f) {
    if (!f || !f.kopie || isDemo()) return Promise.resolve(null);
    if (adressen[f.id]) return Promise.resolve(adressen[f.id]);
    if (bezig[f.id]) return bezig[f.id];
    bezig[f.id] = (async () => {
      let blob = await kast.lees(f.id);
      if (!blob) {
        blob = await new Promise(ok => {
          rij.push(async () => {
            try {
              const j = await vraag('haal', { id: f.id });
              ok(j && j.data ? b64NaarBlob(j.data, j.type) : null);
            } catch (e) { ok(null); }
          });
          volgende();
        });
        if (blob) kast.zet(f.id, blob);
      }
      if (!blob) { delete bezig[f.id]; return null; }
      adressen[f.id] = URL.createObjectURL(blob);
      return adressen[f.id];
    })();
    return bezig[f.id];
  }

  const opToestel = async ids => { const k = new Set(await kast.sleutels()); return ids.filter(id => k.has(id)); };
  const vraagBlijvend = () => { try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) {} };

  function naamVan(f) {
    if (f.naam) return f.naam;
    return `${bronNaam[f.bron] || 'Filmpje'} van ${datum(f.bewaard)}`;
  }

  const dagen = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];
  function datum(iso, metDag = false) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return (metDag ? dagen[d.getDay()] + ' ' : '') + d.getDate() + '/' + (d.getMonth() + 1);
  }

  // ---- praten met het geheugen ----

  async function vraag(a, data = {}) {
    const { api, k } = instelling();
    if (!api) throw new Error('niet-gekoppeld');
    if (api === 'demo') return Demo.vraag(a, data);
    const r = await fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // zo vraagt de browser geen voorafgaande toestemming
      body: JSON.stringify({ ...data, a, k })
    });
    const j = await r.json();
    if (!j.ok) throw new Error(j.fout || 'fout');
    return j;
  }

  async function lijst() {
    const j = await vraag('lijst');
    opslag('volley.laatste', JSON.stringify({ filmpjes: j.filmpjes, training: j.training }));
    return j;
  }
  const laatsteLijst = () => leesJson('volley.laatste', null);

  const bewaar = (tekst, link) => vraag('bewaar', { tekst, link });
  const wijzig = (id, velden) => vraag('wijzig', { id, velden });
  const training = (naam, filmpjes) => vraag('training', { naam, filmpjes });

  // Wat niet doorging (geen internet), blijft op het toestel tot de volgende keer.
  const wachtrij = {
    lees: () => leesJson('volley.wachtrij', []),
    voegToe(item) { const w = wachtrij.lees(); w.push(item); opslag('volley.wachtrij', JSON.stringify(w)); },
    async verstuur() {
      const w = wachtrij.lees();
      if (!w.length || !gekoppeld()) return 0;
      const over = [];
      let gelukt = 0;
      for (const item of w) {
        try { await bewaar(item.tekst, item.link); gelukt++; } catch (e) { over.push(item); }
      }
      opslag('volley.wachtrij', JSON.stringify(over));
      return gelukt;
    }
  };

  // ---- voorbeeldfilmpjes, voor de demo ----

  const Demo = {
    beginstand() {
      const nu = Date.now();
      const dag = 864e5;
      const f = (id, maker, naam, dagenGeleden) => ({
        id: 'd' + id.slice(-6), bewaard: new Date(nu - dagenGeleden * dag).toISOString(), bron: 'tiktok',
        link: `https://www.tiktok.com/${maker}/video/${id}`, embed: id, naam, maker, beeld: '', verborgen: false
      });
      const filmpjes = [
        f('7455320130151828782', '@kivavb', 'Hoek van de arm bij het passen', 1),
        f('7450478065806773550', '@coachchijo', 'Opslag en receptie in golven', 2),
        f('7285060374452358406', '@ace.volleyball', 'Opwarming met drie, 15 op rij', 3),
        f('7296919673461902597', '@cameronperformance', '', 5),
        f('7173907357863316779', '@the_jumpstar', '', 12)
      ];
      Object.assign(filmpjes[0], { labels: ['Onderhands'], niveau: 1, attributen: ['Kegels'], uitleg: 'Per twee: de een gooit aan, de ander past terug met gestrekte armen.', uitbreidingen: 'Moeilijker: aangooien naast de speler, zodat die moet verplaatsen.\nMakkelijker: eerst vangen, dan passen.' });
      Object.assign(filmpjes[1], { labels: ['Opslag', 'Onderhands'], niveau: 2, attributen: ['Net', 'Ballenmand'], uitleg: 'Opslag over het net, aan de overkant ontvangen in golven.' });
      Object.assign(filmpjes[2], { labels: ['Opwarming'], niveau: 1, attributen: [], nagekeken: true });
      return { filmpjes, trainingen: [] };
    },
    stand() {
      let s = leesJson('volley.demo', null);
      if (!s) { s = Demo.beginstand(); Demo.bewaarStand(s); }
      return s;
    },
    bewaarStand(s) { opslag('volley.demo', JSON.stringify(s)); },
    async vraag(a, data) {
      await new Promise(r => setTimeout(r, 250));
      const s = Demo.stand();
      if (a === 'lijst') return { ok: true, filmpjes: s.filmpjes, training: s.trainingen[s.trainingen.length - 1] || null };
      if (a === 'bewaar') {
        const link = zoekLink(data.link) || zoekLink(data.tekst);
        if (!link) throw new Error('geen-link');
        const info = herken(link);
        const dubbel = s.filmpjes.find(x => (info.embed && x.bron === info.bron && x.embed === info.embed) || x.link === info.link);
        if (dubbel) { dubbel.verborgen = false; Demo.bewaarStand(s); return { ok: true, filmpje: { ...dubbel, dubbel: true } }; }
        const nieuw = { id: Math.random().toString(16).slice(2, 10), bewaard: new Date().toISOString(), naam: '', maker: '', beeld: '', verborgen: false, ...info };
        s.filmpjes.unshift(nieuw);
        Demo.bewaarStand(s);
        return { ok: true, filmpje: nieuw };
      }
      if (a === 'wijzig') {
        const x = s.filmpjes.find(y => y.id === data.id);
        if (!x) throw new Error('niet-gevonden');
        Object.assign(x, data.velden);
        Demo.bewaarStand(s);
        return { ok: true, filmpje: x };
      }
      if (a === 'training') {
        const t = { id: Math.random().toString(16).slice(2, 10), gemaakt: new Date().toISOString(), naam: data.naam, filmpjes: data.filmpjes };
        s.trainingen.push(t);
        Demo.bewaarStand(s);
        return { ok: true, training: t };
      }
      throw new Error('onbekend');
    }
  };

  // ---- kleine hulpjes voor de pagina's ----

  function el(tag, attrs = {}, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null) e.append(kid.nodeType ? kid : document.createTextNode(kid));
    return e;
  }

  function registreer() {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  // ---- de fiche van een oefening ----

  const NIVEAUS = ['', 'Eenvoudig', 'Gemiddeld', 'Moeilijk'];
  const ATTRIBUTEN = ['Net', 'Kegels', 'Hoepels', 'Matjes', 'Bank', 'Muur', 'Ladder', 'Hesjes', 'Ballenmand'];
  // Wat zwaar is om op te zetten of af te breken, telt zwaarder bij het ordenen.
  const GEWICHT = { net: 3, bank: 2, matjes: 2, ladder: 2 };
  const lijstOf = v => Array.isArray(v) ? v : String(v || '').split(',').map(x => x.trim()).filter(Boolean);
  const attributenVan = f => lijstOf(f && f.attributen);

  // Wat er verandert tussen twee oefeningen: wat je klaarzet en wat je wegneemt.
  function ombouw(vorige, deze) {
    const a = attributenVan(vorige).map(x => x.toLowerCase());
    const b = attributenVan(deze);
    const bl = b.map(x => x.toLowerCase());
    return {
      erbij: b.filter(x => !a.includes(x.toLowerCase())),
      weg: attributenVan(vorige).filter(x => !bl.includes(x.toLowerCase()))
    };
  }
  function ombouwKost(vorige, deze) {
    const { erbij, weg } = ombouw(vorige, deze);
    return [...erbij, ...weg].reduce((s, x) => s + (GEWICHT[x.toLowerCase()] || 1), 0);
  }

  return {
    opslag, instelling, gekoppeld, isDemo, koppel, zoekLink, herken, speler, bronNaam, bronVan, naamVan, datum,
    lijst, laatsteLijst, bewaar, wijzig, training, wachtrij, el, registreer,
    kopie, opToestel, vraagBlijvend, NIVEAUS, ATTRIBUTEN, attributenVan, ombouw, ombouwKost
  };
})();
