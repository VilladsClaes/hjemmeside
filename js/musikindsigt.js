// Musikindsigt: grafer og vurderinger ud fra hele min lyttehistorik på ListenBrainz.
// Tallene regnes ud af scripts/musikindsigt.py i GitHub Actions hver halve time og lægges i api/musik-indsigt.json.
// Lokalt (python -m http.server) bruges opdigtede eksempeldata fra api/musik-indsigt-eksempel.json.
(function () {
  "use strict";

  var rod = document.querySelector("[data-indsigt]");
  if (!rod || !window.fetch) return;

  var lokal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && !/[?&]live\b/.test(location.search);
  var kilde = lokal ? "api/musik-indsigt-eksempel.json" : "api/musik-indsigt.json";
  var SVGNS = "http://www.w3.org/2000/svg";
  var DAGE = ["man", "tir", "ons", "tor", "fre", "lør", "søn"];
  var MDR = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
  var MDR_LANG = ["januar", "februar", "marts", "april", "maj", "juni", "juli", "august", "september", "oktober", "november", "december"];
  var tal = new Intl.NumberFormat("da-DK");
  var data = null;
  var valg = { ugeur: "alt", top: "alt" };

  // Pæne danske navne til de mest almindelige genre-tags
  var TAGNAVNE = {
    "rock": "Rock", "danish": "Dansk", "pop": "Pop", "alternative": "Alternativ", "melancholic": "Melankolsk", "indie": "Indie",
    "folk": "Folk", "electronic": "Elektronisk", "dance": "Dans", "ambient": "Ambient", "singer-songwriter": "Sangskriver",
    "jazz": "Jazz", "hip-hop": "Hiphop", "hip hop": "Hiphop", "rap": "Rap", "danish hip hop": "Dansk hiphop", "soul": "Soul",
    "classical": "Klassisk", "punk": "Punk", "metal": "Metal", "experimental": "Eksperimenterende", "alternative rock": "Alternativ rock",
    "indie rock": "Indierock", "indie pop": "Indiepop", "electropop": "Elektropop", "post-rock": "Postrock", "trip-hop": "Trip-hop",
    "chillout": "Chillout", "house": "House", "techno": "Techno", "blues": "Blues", "country": "Country", "reggae": "Reggae",
    "soundtrack": "Filmmusik", "acoustic": "Akustisk", "piano": "Klaver", "sad": "Trist", "happy": "Glad", "party": "Fest",
    "post-punk": "Postpunk", "hard rock": "Hård rock", "new wave": "New wave", "synthpop": "Synthpop", "dream pop": "Dream pop",
    "atmospheric": "Atmosfærisk", "instrumental": "Instrumental", "edm": "EDM", "funk": "Funk", "rnb": "R&B", "r&b": "R&B",
    "children's music": "Børnemusik", "idm": "IDM", "downtempo": "Downtempo", "electronica": "Electronica", "modern classical": "Moderne klassisk", "neoclassical": "Neoklassisk", "minimal": "Minimal", "glitch": "Glitch", "drone": "Drone", "film score": "Filmmusik", "deep house": "Deep house", "dansk": "Dansk", "danish pop": "Dansk pop", "dansktop": "Dansktop", "christmas": "Jul"
  };
  var tagNavn = function (t) { return TAGNAVNE[t] || t.charAt(0).toUpperCase() + t.slice(1); };

  // ---------- små hjælpere ----------
  var el = function (tag, klasse, tekst) {
    var e = document.createElement(tag);
    if (klasse) e.className = klasse;
    if (tekst != null) e.textContent = tekst;
    return e;
  };
  var svg = function (tag, attr, forælder) {
    var e = document.createElementNS(SVGNS, tag);
    for (var k in attr) if (attr[k] != null) e.setAttribute(k, attr[k]);
    if (forælder) forælder.appendChild(e);
    return e;
  };
  var tekstSvg = function (forælder, x, y, tekst, attr) {
    var t = svg("text", Object.assign({ x: x, y: y }, attr || {}), forælder);
    t.textContent = tekst;
    return t;
  };
  var bredde = function (e) { return Math.max(280, Math.floor(e.getBoundingClientRect().width)); };
  // Sekventiel skala: én farve (fjord), fra lys til mørk
  var nuance = function (andel) {
    if (andel <= 0) return "var(--viz-tom)";
    return "color-mix(in srgb, var(--viz-seq) " + Math.round(12 + 88 * Math.pow(andel, 0.75)) + "%, var(--viz-tom))";
  };

  // ---------- tooltip ----------
  var tip = el("div", "viz-tip");
  tip.setAttribute("role", "status");
  tip.hidden = true;
  document.body.appendChild(tip);
  var visTip = function (tekst, x, y) {
    tip.textContent = "";
    tekst.split("\n").forEach(function (linje, i) {
      tip.appendChild(el(i ? "span" : "strong", "", linje));
    });
    tip.hidden = false;
    var r = tip.getBoundingClientRect();
    var left = Math.min(window.innerWidth - r.width - 8, Math.max(8, x - r.width / 2));
    var top = y - r.height - 14;
    if (top < 8) top = y + 18;
    tip.style.left = left + "px";
    tip.style.top = top + "px";
  };
  var skjulTip = function () { tip.hidden = true; };
  rod.addEventListener("pointermove", function (e) {
    var m = e.target.closest && e.target.closest("[data-tip]");
    if (m) visTip(m.getAttribute("data-tip"), e.clientX, e.clientY);
    else skjulTip();
  });
  rod.addEventListener("pointerleave", skjulTip);
  rod.addEventListener("focusin", function (e) {
    var m = e.target.closest && e.target.closest("[data-tip]");
    if (!m) return;
    var r = m.getBoundingClientRect();
    visTip(m.getAttribute("data-tip"), r.left + r.width / 2, r.top);
  });
  rod.addEventListener("focusout", skjulTip);
  window.addEventListener("scroll", skjulTip, { passive: true });

  // ---------- vurderingen ----------
  var IKON = { boern: "🧸", fest: "🪩", trist: "🌧️", glad: "☀️", energi: "⚡", rolig: "🌙", repeat: "🔁", ny: "🧭", stille: "🤫", meget: "🎧", selv: "🙂" };
  var tegnVurdering = function (v, d) {
    var boks = rod.querySelector("[data-vurdering]");
    boks.textContent = "";
    var type = v.signaler && v.signaler.length ? v.signaler[0].type : "selv";
    boks.setAttribute("data-type", type);

    var venstre = el("div", "vurdering-tekst");
    var top = el("p", "eyebrow-lille", "Sådan har jeg det, ifølge min musik");
    venstre.appendChild(top);
    var h = el("h3");
    h.appendChild(el("span", "vurdering-ikon", IKON[type] || "🎵")).setAttribute("aria-hidden", "true");
    h.appendChild(document.createTextNode(v.overskrift));
    venstre.appendChild(h);
    venstre.appendChild(el("p", "vurdering-forklaring", v.tekst));

    if (v.signaler && v.signaler.length > 1) {
      var ul = el("ul", "signaler");
      v.signaler.slice(1).forEach(function (s) {
        var li = el("li");
        li.appendChild(el("span", "", (IKON[s.type] || "•") + " ")).setAttribute("aria-hidden", "true");
        li.appendChild(el("strong", "", s.titel + ". "));
        li.appendChild(document.createTextNode(s.tekst));
        ul.appendChild(li);
      });
      venstre.appendChild(ul);
    }
    boks.appendChild(venstre);

    // Højre side: hvor meget ligner ugen mig selv + denne uge mod normalt
    var hoejre = el("div", "vurdering-tal");
    if (v.match != null) {
      var maaler = el("div", "match");
      var s = svg("svg", { viewBox: "0 0 120 120", "aria-hidden": "true" });
      var r = 50, omkreds = 2 * Math.PI * r;
      svg("circle", { cx: 60, cy: 60, r: r, class: "match-spor" }, s);
      svg("circle", { cx: 60, cy: 60, r: r, class: "match-vaerdi", "stroke-dasharray": (omkreds * v.match / 100) + " " + omkreds, transform: "rotate(-90 60 60)" }, s);
      maaler.appendChild(s);
      var mt = el("div", "match-tekst");
      mt.appendChild(el("strong", "", v.match + " %"));
      mt.appendChild(el("span", "", "ligner mig selv"));
      maaler.appendChild(mt);
      maaler.setAttribute("role", "img");
      maaler.setAttribute("aria-label", "Ugens musik ligner min sædvanlige smag " + v.match + " procent");
      hoejre.appendChild(maaler);
    }
    var u = v.uge, n = v.normalt;
    var raekker = [
      ["Numre", tal.format(u.n), tal.format(n.n), "pr. uge"],
      ["Stemning", fortegn(u.v), fortegn(n.v), "fra −100 trist til +100 glad"],
      ["Energi", fortegn(u.e), fortegn(n.e), "fra −100 rolig til +100 vild"],
      ["Festmusik", pct(u.fest), pct(n.fest)],
      ["Børnemusik", pct(u.boern), pct(n.boern)],
      ["Nye kunstnere", pct(u.nye), pct(n.nye)]
    ];
    var tabel = el("table", "sammenlign");
    var thead = el("thead");
    var hr = el("tr");
    ["", "Denne uge", "Normalt"].forEach(function (t) { hr.appendChild(el("th", "", t)); });
    hr.firstChild.setAttribute("aria-label", "Mål");
    thead.appendChild(hr);
    tabel.appendChild(thead);
    var tb = el("tbody");
    raekker.forEach(function (rk) {
      var tr = el("tr");
      var th = el("th", "", rk[0]);
      th.scope = "row";
      if (rk[3]) th.title = rk[3];
      tr.appendChild(th);
      tr.appendChild(el("td", "", rk[1]));
      tr.appendChild(el("td", "", rk[2]));
      tb.appendChild(tr);
    });
    tabel.appendChild(tb);
    hoejre.appendChild(tabel);
    boks.appendChild(hoejre);
  };
  var fortegn = function (x) {
    if (x == null) return "–";
    var r = Math.round(x * 100);
    return (r > 0 ? "+" : r < 0 ? "−" : "") + Math.abs(r);
  };
  var pct = function (x) { return Math.round((x || 0) * 100) + " %"; };

  // ---------- nøgletal ----------
  var tegnTal = function (d) {
    var boks = rod.querySelector("[data-tal]");
    boks.textContent = "";
    var r = d.rekorder;
    var fakta = [
      [tal.format(d.antal), "numre i alt", "siden " + new Date(d.foerste * 1000).toLocaleDateString("da-DK", { month: "long", year: "numeric" })],
      [tal.format(d.kunstnere), "kunstnere", tal.format(d.numre) + " forskellige numre"],
      [tal.format(d.pr_dag).replace(/,0$/, ""), "numre om dagen", "i gennemsnit, i " + tal.format(d.aar) + " år"],
      [r.kronotype, "kronotype", "flest numre kl. " + pad(r.top_time) + "–" + pad((r.top_time + 1) % 24)],
      [tal.format(r.streak) + " dage", "længste stribe", r.streak_nu > 1 ? "den nuværende er på " + r.streak_nu + " dage" : "dage i træk med musik"],
      [tal.format(r.dag_antal), "numre på én dag", "rekorden, d. " + new Date(r.dag).toLocaleDateString("da-DK", { day: "numeric", month: "long", year: "numeric" })]
    ];
    fakta.forEach(function (f) {
      var k = el("div", "stat");
      k.appendChild(el("strong", "", f[0]));
      k.appendChild(el("span", "", f[1]));
      k.appendChild(el("small", "", f[2]));
      boks.appendChild(k);
    });
  };
  var pad = function (n) { return (n < 10 ? "0" : "") + n; };

  // ---------- heatmap: ugedag × time ----------
  var tegnUgeur = function (d) {
    var boks = rod.querySelector("[data-ugeur]");
    var m = valg.ugeur === "30" ? d.ugeur30 : d.ugeur;
    var w = bredde(boks), venstre = 34, top = 4, bund = 22;
    var celle = (w - venstre) / 24;
    var hoejde = Math.min(26, Math.max(16, celle));
    var h = top + hoejde * 7 + bund;
    var maks = 1, sum = 0;
    m.forEach(function (r) { r.forEach(function (x) { maks = Math.max(maks, x); sum += x; }); });
    var s = svg("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h, role: "img", "aria-label": "Heatmap over hvornår på ugen og døgnet jeg lytter til musik" });
    m.forEach(function (raekke, dag) {
      tekstSvg(s, 0, top + hoejde * dag + hoejde / 2 + 4, DAGE[dag], { class: "viz-akse" });
      raekke.forEach(function (x, time) {
        var r = svg("rect", {
          x: venstre + time * celle + 1, y: top + hoejde * dag + 1, width: Math.max(1, celle - 2), height: hoejde - 2, rx: 3,
          style: "fill:" + nuance(x / maks),
          "data-tip": DAGE[dag].charAt(0).toUpperCase() + DAGE[dag].slice(1) + "dag kl. " + pad(time) + "–" + pad((time + 1) % 24) + "\n" + tal.format(x) + " numre · " + (sum ? (100 * x / sum).toFixed(1).replace(".", ",") : 0) + " % af alle"
        }, s);
        r.classList.add("viz-celle");
      });
    });
    var trin = w < 520 ? 6 : 3;
    for (var t = 0; t < 24; t += trin) tekstSvg(s, venstre + t * celle + 1, h - 6, pad(t), { class: "viz-akse" });
    boks.replaceChildren(s);
  };

  // ---------- kalender: det seneste år ----------
  var tegnKalender = function (d) {
    var boks = rod.querySelector("[data-kalender]");
    var start = new Date(d.dage.start + "T12:00:00");
    var antal = d.dage.antal;
    var uger = Math.ceil(antal.length / 7);
    var w = bredde(boks), venstre = 30, top = 18;
    var celle = Math.max(11, Math.min(16, (w - venstre) / uger));
    // På smalle skærme vises kun de seneste uger, så felterne ikke bliver bittesmå
    var synlige = Math.min(uger, Math.floor((w - venstre) / celle));
    if (synlige < uger) {
      var spring = (uger - synlige) * 7;
      start = new Date(start.getTime() + spring * 86400000);
      antal = antal.slice(spring);
      uger = synlige;
    }
    var h = top + celle * 7 + 4;
    var sorteret = antal.slice().sort(function (a, b) { return a - b; });
    var maks = sorteret[Math.floor(sorteret.length * 0.97)] || 1; // ekstreme dage må ikke gøre resten blege
    var s = svg("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h, role: "img", "aria-label": "Kalender over hvor meget musik jeg har hørt hver dag det seneste år" });
    [0, 2, 4].forEach(function (dag) { tekstSvg(s, 0, top + celle * dag + celle / 2 + 4, DAGE[dag], { class: "viz-akse" }); });
    var sidsteMd = -1;
    antal.forEach(function (x, i) {
      var dato = new Date(start.getTime() + i * 86400000);
      var uge = Math.floor(i / 7), dag = i % 7;
      if (dag === 0 && dato.getDate() <= 7 && dato.getMonth() !== sidsteMd) {
        sidsteMd = dato.getMonth();
        if (venstre + uge * celle < w - 20) tekstSvg(s, venstre + uge * celle, 11, MDR[sidsteMd], { class: "viz-akse" });
      }
      svg("rect", {
        x: venstre + uge * celle + 1, y: top + dag * celle + 1, width: celle - 2, height: celle - 2, rx: 2,
        style: "fill:" + nuance(Math.min(1, x / maks)), class: "viz-celle",
        "data-tip": dato.toLocaleDateString("da-DK", { weekday: "long", day: "numeric", month: "long", year: "numeric" }) + "\n" + tal.format(x) + " numre"
      }, s);
    });
    boks.replaceChildren(s);
  };

  // ---------- tidslinje: numre pr. måned gennem alle årene ----------
  var tegnTidslinje = function (d) {
    var boks = rod.querySelector("[data-tidslinje]");
    var mdr = d.maaneder;
    var w = bredde(boks), venstre = 44, top = 10, bund = 24, h = 200;
    var plotH = h - top - bund;
    var maks = Math.max.apply(null, mdr.map(function (m) { return m[1]; })) || 1;
    var skala = niceMaks(maks);
    var bw = (w - venstre) / mdr.length;
    var s = svg("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h, role: "img", "aria-label": "Søjlediagram over antal numre pr. måned" });
    [0, 0.5, 1].forEach(function (f) {
      var y = top + plotH * (1 - f);
      svg("line", { x1: venstre, x2: w, y1: y, y2: y, class: f ? "viz-gitter" : "viz-basis" }, s);
      tekstSvg(s, venstre - 6, y + 4, tal.format(Math.round(skala * f)), { class: "viz-akse", "text-anchor": "end" });
    });
    mdr.forEach(function (m, i) {
      var bh = plotH * m[1] / skala;
      var x = venstre + i * bw;
      var dele = m[0].split("-");
      var tipTekst = MDR_LANG[+dele[1] - 1] + " " + dele[0] + "\n" + tal.format(m[1]) + " numre";
      if (bh > 0) svg("path", { d: bjaelke(x + (bw > 4 ? 1 : 0), top + plotH, Math.max(1, bw - (bw > 4 ? 2 : bw > 2 ? 1 : 0)), bh), class: "viz-bar" }, s);
      svg("rect", { x: x, y: top, width: bw, height: plotH, class: "viz-hit", "data-tip": tipTekst }, s);
      if (dele[1] === "01") {
        var aarTrin = Math.max(1, Math.ceil(36 / (bw * 12)));
        if (+dele[0] % aarTrin === 0 && x < w - 30) tekstSvg(s, x, h - 6, dele[0], { class: "viz-akse" });
      }
    });
    boks.replaceChildren(s);
  };
  // Søjle med afrundet top, flad mod bunden
  var bjaelke = function (x, bundY, bw, bh) {
    var r = Math.min(4, bw / 2, bh);
    var y = bundY - bh;
    return "M" + x + "," + bundY + "V" + (y + r) + "Q" + x + "," + y + " " + (x + r) + "," + y + "H" + (x + bw - r) + "Q" + (x + bw) + "," + y + " " + (x + bw) + "," + (y + r) + "V" + bundY + "Z";
  };
  var niceMaks = function (x) {
    var p = Math.pow(10, Math.floor(Math.log10(x)));
    var n = [1, 2, 2.5, 5, 10].find(function (k) { return k * p >= x; });
    return n * p;
  };

  // ---------- genrer gennem årene (100 % stablet areal) ----------
  var tegnGenrer = function (d) {
    var boks = rod.querySelector("[data-genrer]");
    var g = d.genrer_aar;
    if (!g || g.aar.length < 2) { boks.replaceChildren(el("p", "viz-tom-tekst", "Der skal mindst to års musik til, før udviklingen kan vises.")); return; }
    var serier = g.tags.map(function (t, i) { return { navn: tagNavn(t), klasse: "s" + (i + 1), v: g.andele.map(function (r) { return r[i]; }) }; });
    // Tag-vægte overlapper ikke 1:1 med lytninger, så hvert år normaliseres, og resten bliver "Andet"
    var andet = g.andele.map(function (r) { return Math.max(0, 1 - r.reduce(function (a, b) { return a + b; }, 0)); });
    serier.push({ navn: "Andet", klasse: "s-andet", v: andet });
    var totaler = g.aar.map(function (_, j) { return serier.reduce(function (a, s) { return a + s.v[j]; }, 0) || 1; });
    var w = bredde(boks), venstre = 36, top = 6, bund = 24, h = 230;
    var plotH = h - top - bund, plotW = w - venstre - 4;
    var x = function (j) { return venstre + plotW * j / (g.aar.length - 1); };
    var s = svg("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h, role: "img", "aria-label": "Hvordan fordelingen af genrer har ændret sig år for år" });
    var under = g.aar.map(function () { return 0; });
    serier.forEach(function (se) {
      var over = under.map(function (u, j) { return u + se.v[j] / totaler[j]; });
      var sti = "M" + g.aar.map(function (_, j) { return x(j) + "," + (top + plotH * (1 - over[j])); }).join("L");
      for (var j = g.aar.length - 1; j >= 0; j--) sti += "L" + x(j) + "," + (top + plotH * (1 - under[j]));
      svg("path", { d: sti + "Z", class: "viz-areal " + se.klasse }, s);
      se.under = under; se.over = over;
      under = over;
    });
    [0, 0.5, 1].forEach(function (f) { tekstSvg(s, venstre - 6, top + plotH * (1 - f) + 4, Math.round(f * 100) + " %", { class: "viz-akse", "text-anchor": "end" }); });
    var trin = Math.ceil(g.aar.length / Math.max(2, Math.floor(plotW / 48)));
    g.aar.forEach(function (aar, j) {
      var sidste = j === g.aar.length - 1;
      if ((j % trin === 0 && (sidste || x(g.aar.length - 1) - x(j) > 40)) || sidste) tekstSvg(s, x(j), h - 6, aar, { class: "viz-akse", "text-anchor": j === 0 ? "start" : j === g.aar.length - 1 ? "end" : "middle" });
      var x0 = j === 0 ? venstre : (x(j - 1) + x(j)) / 2, x1 = j === g.aar.length - 1 ? w : (x(j) + x(j + 1)) / 2;
      var linjer = serier.map(function (se) { return se.navn + ": " + Math.round(100 * se.v[j] / totaler[j]) + " %"; }).join("\n");
      var hit = svg("rect", { x: x0, y: top, width: x1 - x0, height: plotH, class: "viz-hit", "data-tip": aar + " · " + tal.format(g.antal[j]) + " numre\n" + linjer }, s);
      hit.addEventListener("pointerenter", function () { kryds.setAttribute("x1", x(j)); kryds.setAttribute("x2", x(j)); kryds.style.opacity = 1; });
    });
    var kryds = svg("line", { x1: 0, x2: 0, y1: top, y2: top + plotH, class: "viz-kryds" }, s);
    s.addEventListener("pointerleave", function () { kryds.style.opacity = 0; });
    var legende = el("ul", "viz-legende");
    serier.forEach(function (se) {
      var li = el("li");
      li.appendChild(el("i", "viz-prik " + se.klasse));
      li.appendChild(document.createTextNode(se.navn));
      legende.appendChild(li);
    });
    boks.replaceChildren(s, legende);
  };

  // ---------- stemningskort: valens × energi ----------
  var tegnStemning = function (d) {
    var boks = rod.querySelector("[data-stemning]");
    var st = d.stemning;
    var punkter = st.uger.slice();
    var alle = punkter.concat([st.basis]);
    var rx = Math.max(0.25, Math.max.apply(null, alle.map(function (p) { return Math.abs(p.v - st.basis.v); })) * 1.35);
    var ry = Math.max(0.25, Math.max.apply(null, alle.map(function (p) { return Math.abs(p.e - st.basis.e); })) * 1.35);
    var w = bredde(boks), h = Math.min(320, Math.round(w * 0.8)), pad = 8;
    var x = function (v) { return pad + (w - 2 * pad) * (0.5 + (v - st.basis.v) / (2 * rx)); };
    var y = function (e) { return pad + (h - 2 * pad) * (0.5 - (e - st.basis.e) / (2 * ry)); };
    var s = svg("svg", { width: w, height: h, viewBox: "0 0 " + w + " " + h, role: "img", "aria-label": "Stemningskort: ugens musik sammenlignet med min normale stemning og energi" });
    svg("line", { x1: x(st.basis.v), x2: x(st.basis.v), y1: pad, y2: h - pad, class: "viz-gitter" }, s);
    svg("line", { x1: pad, x2: w - pad, y1: y(st.basis.e), y2: y(st.basis.e), class: "viz-gitter" }, s);
    tekstSvg(s, w - pad - 2, pad + 12, "gladere · mere energi", { class: "viz-hjoerne", "text-anchor": "end" });
    tekstSvg(s, pad + 2, pad + 12, "mørkere · mere energi", { class: "viz-hjoerne" });
    tekstSvg(s, w - pad - 2, h - pad - 4, "gladere · roligere", { class: "viz-hjoerne", "text-anchor": "end" });
    tekstSvg(s, pad + 2, h - pad - 4, "mørkere · roligere", { class: "viz-hjoerne" });
    svg("polyline", { points: punkter.map(function (p) { return x(p.v) + "," + y(p.e); }).join(" "), class: "viz-spor" }, s);
    // Normalen som en ring
    svg("circle", { cx: x(st.basis.v), cy: y(st.basis.e), r: 9, class: "viz-normal", "data-tip": "Normalt\nstemning " + fortegn(st.basis.v) + " · energi " + fortegn(st.basis.e) }, s);
    punkter.forEach(function (p, i) {
      var nu = p.uge === "nu";
      var c = svg("circle", {
        cx: x(p.v), cy: y(p.e), r: nu ? 8 : 4.5, class: nu ? "viz-nu" : "viz-uge",
        style: nu ? null : "opacity:" + (0.35 + 0.65 * i / punkter.length),
        "data-tip": (nu ? "De sidste 7 dage" : "Uge " + p.uge.split("-U")[1] + ", " + p.uge.split("-")[0]) + "\nstemning " + fortegn(p.v) + " · energi " + fortegn(p.e) + " · " + tal.format(p.n) + " numre"
      }, s);
      if (nu) tekstSvg(s, x(p.v) + (x(p.v) > w - 90 ? -12 : 12), y(p.e) + 4, "Denne uge", { class: "viz-etiket", "text-anchor": x(p.v) > w - 90 ? "end" : "start" });
    });
    tekstSvg(s, x(st.basis.v) + 13, y(st.basis.e) + 16, "Normalt", { class: "viz-etiket viz-etiket-dæmpet" });
    boks.replaceChildren(s);
  };

  // ---------- personlighed ----------
  var tegnPersonlighed = function (d) {
    var boks = rod.querySelector("[data-personlighed]");
    var ul = el("ul", "traek");
    d.personlighed.forEach(function (p) {
      var li = el("li");
      var top = el("div", "traek-top");
      top.appendChild(el("strong", "", p.navn));
      top.appendChild(el("span", "", p.score + " / 100"));
      li.appendChild(top);
      var bar = el("div", "traek-bar");
      bar.setAttribute("role", "meter");
      bar.setAttribute("aria-valuemin", "0");
      bar.setAttribute("aria-valuemax", "100");
      bar.setAttribute("aria-valuenow", p.score);
      bar.setAttribute("aria-label", p.navn);
      var fyld = el("i");
      fyld.style.width = p.score + "%";
      bar.appendChild(fyld);
      li.appendChild(bar);
      li.appendChild(el("p", "", p.tekst));
      ul.appendChild(li);
    });
    var fam = el("div", "familier");
    fam.appendChild(el("p", "familier-titel", "Min smag i MUSIC-modellen"));
    var stak = el("div", "stak");
    var legende = el("ul", "viz-legende");
    d.familier.forEach(function (f, i) {
      var del = el("i", "s" + (i + 1));
      del.style.flexGrow = Math.max(0.001, f[1]);
      del.setAttribute("data-tip", f[0] + "\n" + Math.round(f[1] * 100) + " % af min musik");
      stak.appendChild(del);
      var li = el("li");
      li.appendChild(el("i", "viz-prik s" + (i + 1)));
      li.appendChild(document.createTextNode(f[0] + " " + Math.round(f[1] * 100) + " %"));
      legende.appendChild(li);
    });
    fam.appendChild(stak);
    fam.appendChild(legende);
    boks.replaceChildren(ul, fam);
  };

  // ---------- topkunstnere og genrer ----------
  var tegnTop = function (d) {
    var boks = rod.querySelector("[data-top]");
    var liste = valg.top === "30" ? d.topkunstnere30 : d.topkunstnere;
    var ol = el("ol", "top-liste");
    var maks = liste.length ? liste[0][1] : 1;
    liste.forEach(function (k) {
      var li = el("li");
      var a = el("a");
      a.href = "https://musicbrainz.org/search?type=artist&query=" + encodeURIComponent(k[0]);
      a.rel = "noopener";
      a.textContent = k[0];
      li.appendChild(a);
      li.appendChild(el("span", "", tal.format(k[1])));
      var bar = el("i");
      bar.style.width = (100 * k[1] / maks) + "%";
      li.appendChild(bar);
      ol.appendChild(li);
    });
    var tags = el("ul", "tag-sky");
    d.toptags.forEach(function (t) {
      var li = el("li", "", tagNavn(t[0]));
      li.setAttribute("data-tip", tagNavn(t[0]) + "\n" + (t[1] * 100).toFixed(1).replace(".", ",") + " % af alle tags");
      li.style.setProperty("--vaegt", Math.min(1, t[1] / d.toptags[0][1]));
      tags.appendChild(li);
    });
    boks.replaceChildren(ol, tags);
  };

  var vaelgere = function () {
    rod.querySelectorAll("[data-vaelg]").forEach(function (gruppe) {
      var hvad = gruppe.getAttribute("data-vaelg");
      gruppe.querySelectorAll("button").forEach(function (b) {
        b.setAttribute("aria-pressed", b.value === valg[hvad] ? "true" : "false");
        b.onclick = function () {
          valg[hvad] = b.value;
          vaelgere();
          if (hvad === "ugeur") tegnUgeur(data);
          else tegnTop(data);
        };
      });
    });
  };

  var tegnAlt = function () {
    if (!data) return;
    [tegnVurdering.bind(null, data.vurdering), tegnTal, tegnUgeur, tegnKalender, tegnTidslinje, tegnGenrer, tegnStemning, tegnPersonlighed, tegnTop].forEach(function (f) {
      try { f(data); } catch (e) { if (window.console) console.error(e); }
    });
    var stempel = rod.querySelector("[data-indsigt-tid]");
    stempel.textContent = "Opdateret " + new Date(data.opdateret * 1000).toLocaleString("da-DK", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) +
      (data.henter_stadig ? ". Den gamle historik er stadig ved at blive hentet, så tallene vokser endnu." : ".");
  };

  var sidst = "";
  var hent = function () {
    fetch(kilde, { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !d.antal || !d.vurdering) return;
        var noegle = d.opdateret + ":" + d.antal;
        if (noegle === sidst) return;
        sidst = noegle;
        data = d;
        rod.hidden = false;
        var sektion = rod.closest("[data-musik]");
        if (sektion) sektion.hidden = false;
        var menupunkt = document.querySelector("[data-musik-link]");
        if (menupunkt) menupunkt.hidden = false;
        vaelgere();
        tegnAlt();
      })
      .catch(function () {});
  };

  hent();
  setInterval(function () { if (!document.hidden) hent(); }, 5 * 60000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) hent(); });
  var bredSidst = window.innerWidth, timer;
  window.addEventListener("resize", function () {
    if (window.innerWidth === bredSidst) return;
    bredSidst = window.innerWidth;
    clearTimeout(timer);
    timer = setTimeout(tegnAlt, 150);
  });
})();
