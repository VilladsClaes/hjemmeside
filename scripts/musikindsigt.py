#!/usr/bin/env python3
"""Musikindsigt: hele min lyttehistorik fra ListenBrainz, gjort til grafer og (halvseriøse) vurderinger.

Kører i GitHub Actions (se .github/workflows/musikindsigt.yml) hver halve time:

  1. Henter nye lytninger fra ListenBrainz siden sidste kørsel. Er historikken tom, hentes ALT
     (i bidder, så en kørsel aldrig tager mere end --tidsbudget sekunder).
  2. Slår genre-tags op for kunstnerne (MusicBrainz' tags via ListenBrainz) og gemmer dem.
  3. Regner statistik, stemning og "personlighed" ud og skriver én lille JSON-fil,
     som forsiden viser (api/musik-indsigt.json på webhotellet).

Rådata (alle lytninger) ligger på grenen "musikdata" som historik/ÅÅÅÅ-MM.tsv, så master
ikke får en commit hver halve time. Telefonen (pano scrobbler, inkl. Androids
"Hvad spiller"-genkendelse) og computeren scrobbler til ListenBrainz, så alt ender samme sted.
Last.fm blev droppet, fordi deres API kræver Pro-abonnement for at læse historikken.

Kommandoer:
  opdater   hent nyt fra ListenBrainz, slå tags op og skriv JSON (ingen nøgle nødvendig)
  analyser  skriv kun JSON ud fra de data, der allerede ligger lokalt
  importer  læs en CSV-eksport (fx fra lastfm-to-csv) ind i historikken
  eksempel  lav opdigtet eksempeldata til lokal udvikling (api/musik-indsigt-eksempel.json)

Kun Pythons standardbibliotek, så der skal ikke installeres noget.
"""

import argparse
import csv
import glob
import json
import math
import os
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

BRUGER = os.environ.get("LISTENBRAINZ_USER") or "villadsclaes"
API = "https://api.listenbrainz.org/"
UGEDAGE = ["man", "tir", "ons", "tor", "fre", "lør", "søn"]

# ---------------------------------------------------------------------------
# Dansk tid uden eksterne pakker (EU's sommertid: sidste søndag i marts til sidste søndag i oktober, kl. 01 UTC)
# ---------------------------------------------------------------------------

_sommertid = {}


def _sidste_soendag(aar, maaned):
    d = datetime(aar, maaned, 31)
    return d - timedelta(days=(d.weekday() + 1) % 7)


def lokal(uts):
    """Unix-tid -> naiv datetime i dansk tid."""
    u = datetime(1970, 1, 1) + timedelta(seconds=uts)
    graenser = _sommertid.get(u.year)
    if graenser is None:
        graenser = (_sidste_soendag(u.year, 3).replace(hour=1), _sidste_soendag(u.year, 10).replace(hour=1))
        _sommertid[u.year] = graenser
    return u + timedelta(hours=2 if graenser[0] <= u < graenser[1] else 1)


# ---------------------------------------------------------------------------
# Historik på disk: historik/ÅÅÅÅ-MM.tsv med linjer "uts<TAB>kunstner<TAB>nummer<TAB>album"
# ---------------------------------------------------------------------------


def _ren(s):
    return re.sub(r"[\t\r\n]+", " ", (s or "").strip())


def laes_historik(mappe):
    spor = []
    for sti in sorted(glob.glob(os.path.join(mappe, "historik", "*.tsv"))):
        with open(sti, encoding="utf-8") as f:
            for linje in f:
                dele = linje.rstrip("\n").split("\t")
                if len(dele) >= 3 and dele[0].isdigit():
                    spor.append((int(dele[0]), dele[1], dele[2], dele[3] if len(dele) > 3 else ""))
    return sorted(set(spor))


def skriv_historik(mappe, spor):
    pr_maaned = defaultdict(list)
    for s in sorted(set(spor)):
        u = datetime(1970, 1, 1) + timedelta(seconds=s[0])
        pr_maaned["%04d-%02d" % (u.year, u.month)].append(s)
    os.makedirs(os.path.join(mappe, "historik"), exist_ok=True)
    for maaned, liste in pr_maaned.items():
        sti = os.path.join(mappe, "historik", maaned + ".tsv")
        tekst = "".join("%d\t%s\t%s\t%s\n" % (s[0], _ren(s[1]), _ren(s[2]), _ren(s[3])) for s in liste)
        try:
            with open(sti, encoding="utf-8") as f:
                if f.read() == tekst:
                    continue
        except FileNotFoundError:
            pass
        with open(sti, "w", encoding="utf-8", newline="\n") as f:
            f.write(tekst)


def laes_json(sti, standard):
    try:
        with open(sti, encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, ValueError):
        return standard


def skriv_json(sti, data, kompakt=False):
    os.makedirs(os.path.dirname(os.path.abspath(sti)), exist_ok=True)
    with open(sti, "w", encoding="utf-8", newline="\n") as f:
        if kompakt:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(data, f, ensure_ascii=False, indent=1, sort_keys=True)
        f.write("\n")


# ---------------------------------------------------------------------------
# CSV-import (lastfm-to-csv: kunstner, album, nummer, "31 Dec 2020 23:59" uden overskrift; andre formater med overskrift)
# ---------------------------------------------------------------------------

_DATOFORMATER = ["%d %b %Y %H:%M", "%d %b %Y, %H:%M", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%d/%m/%Y %H:%M"]


def _tid(felt):
    felt = (felt or "").strip()
    if re.fullmatch(r"\d{9,10}", felt):
        return int(felt)
    if re.fullmatch(r"\d{12,13}", felt):
        return int(felt) // 1000
    felt = re.sub(r"(Z|[+-]00:?00)$", "", felt)
    for fmt in _DATOFORMATER:
        try:
            return int((datetime.strptime(felt, fmt) - datetime(1970, 1, 1)).total_seconds())
        except ValueError:
            pass
    return None


def importer_csv(sti):
    with open(sti, encoding="utf-8-sig", newline="") as f:
        raekker = list(csv.reader(f))
    if not raekker:
        return []
    hoved = [h.strip().lower() for h in raekker[0]]
    kol = None
    if any(h in ("artist", "track", "title", "song", "date", "uts", "timestamp") for h in hoved):
        def find(*navne):
            for n in navne:
                for i, h in enumerate(hoved):
                    if h == n or h.startswith(n):
                        return i
            return None
        kol = (find("artist"), find("track", "title", "song", "name"), find("album"), find("uts", "timestamp", "date", "time"))
        raekker = raekker[1:]
    spor = []
    for r in raekker:
        if kol:
            hent = lambda i: r[i] if i is not None and i < len(r) else ""
            kunstner, nummer, album, t = hent(kol[0]), hent(kol[1]), hent(kol[2]), _tid(hent(kol[3]))
        else:
            if len(r) < 4:
                continue
            kunstner, album, nummer, t = r[0], r[1], r[2], _tid(r[3])
        if t and t > 946684800 and kunstner and nummer:  # spring "1 Jan 1970"-fejl over
            spor.append((t, _ren(kunstner), _ren(nummer), _ren(album)))
    return spor


# ---------------------------------------------------------------------------
# Last.fm
# ---------------------------------------------------------------------------


def listenbrainz(sti, **params):
    """GET mod ListenBrainz' åbne API. Der skal ingen nøgle til, men en token (LISTENBRAINZ_TOKEN) giver højere grænser."""
    url = API + sti + ("?" + urllib.parse.urlencode(params) if params else "")
    hoved = {"User-Agent": "musikindsigt/1.0 (personligt hobbyprojekt)"}
    token = os.environ.get("LISTENBRAINZ_TOKEN", "").strip()
    if token:
        hoved["Authorization"] = "Token " + token
    for forsoeg in range(6):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=hoved), timeout=60) as svar:
                tilbage = svar.headers.get("X-RateLimit-Remaining")
                if tilbage is not None and int(tilbage) < 2:
                    time.sleep(int(svar.headers.get("X-RateLimit-Reset-In") or 5) + 1)
                return json.load(svar)
        except urllib.error.HTTPError as fejl:
            try:
                besked = json.load(fejl).get("error")
            except (ValueError, AttributeError):
                besked = None
            if fejl.code == 429:
                vent = int(fejl.headers.get("X-RateLimit-Reset-In") or 10) + 1
                print("  for mange kald, venter %d s" % vent, file=sys.stderr)
                time.sleep(vent)
                continue
            if 400 <= fejl.code < 500:
                raise SystemExit("ListenBrainz afviste %s (HTTP %d): %s" % (sti, fejl.code, besked))
            if forsoeg == 5:
                raise
            print("  forsøg %d fejlede (HTTP %d), prøver igen" % (forsoeg + 1, fejl.code), file=sys.stderr)
            time.sleep(2 + forsoeg * 3)
        except (urllib.error.URLError, TimeoutError, ValueError) as fejl:
            if forsoeg == 5:
                raise
            print("  forsøg %d fejlede (%s), prøver igen" % (forsoeg + 1, fejl), file=sys.stderr)
            time.sleep(2 + forsoeg * 3)


def hent_scrobbles(spor, tilstand, mbids, deadline):
    """Henter manglende lytninger, nyeste først, 1000 ad gangen.

    Et 'hul' (fra, til) huskes i tilstanden, så en stor første hentning fortsætter ved næste kørsel.
    Kunstnernes MusicBrainz-id'er gemmes i mbids, så genrerne kan slås op bagefter.
    """
    hul = tilstand.get("hul")
    if not hul or "side" in hul:  # "side" stammer fra den gamle Last.fm-version
        senest = max((s[0] for s in spor), default=0)
        hul = {"fra": senest + 1, "til": int(time.time()) + 1}
    nye = []
    while time.time() < deadline:
        data = listenbrainz("1/user/%s/listens" % urllib.parse.quote(BRUGER), count=1000, max_ts=hul["til"])
        lytninger = ((data or {}).get("payload") or {}).get("listens") or []
        foer = len(nye)
        mindst = hul["til"]
        for l in lytninger:
            t = int(l.get("listened_at") or 0)
            mindst = min(mindst, t)
            if t < hul["fra"]:
                continue
            md = l.get("track_metadata") or {}
            kunstner, nummer = _ren(md.get("artist_name")), _ren(md.get("track_name"))
            if not kunstner or not nummer:
                continue
            nye.append((t, kunstner, nummer, _ren(md.get("release_name"))))
            kort = md.get("mbid_mapping") or {}
            ids = kort.get("artist_mbids") or (md.get("additional_info") or {}).get("artist_mbids") or []
            if ids and kunstner not in mbids:
                mbids[kunstner] = ids[0]
        print("  %d lytninger før %s" % (len(nye) - foer, datetime.fromtimestamp(hul["til"], timezone.utc).strftime("%Y-%m-%d")))
        if not lytninger or mindst < hul["fra"]:
            hul = None
            break
        # max_ts er eksklusiv; +1 og dubletfjernelse sikrer, at lytninger med samme sekund ikke tabes
        hul["til"] = mindst + 1 if mindst + 1 < hul["til"] else mindst
        time.sleep(0.3)
    tilstand["hul"] = hul
    return nye


def hent_tags(spor, tags, mbids, deadline, maks):
    """Slår genre-tags op i MusicBrainz' data via ListenBrainz, op til 25 kunstnere pr. kald."""
    taelling = Counter(s[1] for s in spor)
    mangler = [k for k, _ in taelling.most_common() if k not in tags and k in mbids][:maks]
    for i in range(0, len(mangler), 25):
        if time.time() > deadline:
            break
        bid = mangler[i:i + 25]
        data = listenbrainz("1/metadata/artist/", artist_mbids=",".join(mbids[k] for k in bid), inc="tag") or []
        pr_mbid = {}
        for a in data if isinstance(data, list) else []:
            liste = ((a.get("tag") or {}).get("artist")) or []
            liste = sorted(liste, key=lambda t: -int(t.get("count") or 0))
            pr_mbid[a.get("artist_mbid") or a.get("mbid")] = [[t["tag"].strip().lower(), int(t.get("count") or 0)] for t in liste[:12] if int(t.get("count") or 0) >= 1]
        for k in bid:
            tags[k] = pr_mbid.get(mbids[k], [])
        print("  tags %d/%d" % (min(i + 25, len(mangler)), len(mangler)))
        time.sleep(0.5)


# ---------------------------------------------------------------------------
# Ordbøger: hvad tags siger om stemning, energi, fest, børn og "personlighed"
# ---------------------------------------------------------------------------

# tag: (valens -1 trist .. 1 glad, energi -1 rolig .. 1 vild)
STEMNING = {
    "happy": (1, .4), "feel good": (1, .3), "feelgood": (1, .3), "upbeat": (.8, .6), "fun": (.8, .5), "summer": (.7, .4),
    "party": (.7, .9), "dance": (.6, .8), "disco": (.7, .7), "funk": (.6, .6), "reggae": (.5, .1), "ska": (.6, .7),
    "pop": (.4, .4), "dance-pop": (.6, .7), "electropop": (.4, .6), "synthpop": (.2, .4), "schlager": (.6, .5),
    "dansktop": (.6, .2), "eurodance": (.6, .9), "house": (.4, .8), "edm": (.4, 1), "electro": (.2, .8), "techno": (0, .9),
    "trance": (.3, .9), "drum and bass": (0, 1), "dubstep": (-.1, 1), "hip-hop": (.1, .7), "hip hop": (.1, .7), "rap": (0, .7),
    "danish hip hop": (.1, .7), "trap": (-.1, .7), "rock": (0, .7), "punk": (-.1, 1), "punk rock": (0, 1), "metal": (-.3, 1),
    "hardcore": (-.4, 1), "heavy metal": (-.2, 1), "hard rock": (.1, .9), "grunge": (-.4, .7), "alternative rock": (-.1, .6),
    "alternative": (-.1, .4), "indie rock": (0, .5), "indie pop": (.3, .3), "indie": (0, .2), "britpop": (.2, .5),
    "new wave": (0, .5), "post-punk": (-.4, .5), "soul": (.3, .3), "rnb": (.2, .3), "r&b": (.2, .3), "motown": (.7, .5),
    "jazz": (.1, -.2), "blues": (-.3, 0), "country": (.1, .2), "folk": (-.1, -.5), "singer-songwriter": (-.3, -.5),
    "acoustic": (-.1, -.6), "ambient": (-.2, -1), "chillout": (.1, -.7), "chill": (.1, -.7), "lo-fi": (-.1, -.7),
    "classical": (0, -.6), "piano": (-.2, -.8), "post-rock": (-.3, -.1), "shoegaze": (-.4, -.1), "dream pop": (-.2, -.4),
    "trip-hop": (-.4, -.3), "mellow": (0, -.7), "calm": (.1, -.9), "relax": (.2, -.9), "sleep": (0, -1),
    "sad": (-1, -.4), "melancholic": (-.9, -.4), "melancholy": (-.9, -.4), "melancholia": (-.9, -.4), "depressing": (-1, -.5),
    "depressive": (-1, -.4), "emo": (-.7, .5), "sadcore": (-1, -.6), "slowcore": (-.8, -.7), "heartbreak": (-.9, -.2),
    "breakup": (-.8, -.1), "love": (.4, -.1), "romantic": (.4, -.3), "ballad": (-.3, -.5), "dark": (-.6, .1),
    "darkwave": (-.6, .3), "gothic": (-.6, .2), "christmas": (.7, .1), "jul": (.7, .1), "children's music": (.8, .4),
    "soundtrack": (.1, 0), "epic": (.2, .6), "energetic": (.4, 1), "aggressive": (-.5, 1), "beautiful": (.3, -.4),
    "atmospheric": (-.2, -.5), "uplifting": (.9, .5), "nostalgic": (-.2, -.3),
    "electronic": (.1, .4), "electronica": (.1, .2), "idm": (-.1, .3), "downtempo": (0, -.5), "modern classical": (-.2, -.7),
    "neoclassical": (-.2, -.7), "contemporary classical": (-.2, -.6), "instrumental": (0, -.3), "minimal": (0, -.2),
    "minimal techno": (0, .6), "deep house": (.3, .5), "nu jazz": (.3, .1), "glitch": (-.1, .4), "drone": (-.4, -.8),
    "film score": (0, -.3), "electro-pop": (.4, .6), "dance-punk": (.3, .9), "big beat": (.4, .9), "breakbeat": (.2, .8),
}

FEST = {"party", "dance", "club", "edm", "house", "eurodance", "disco", "schlager", "techno", "dance-pop", "electro",
        "trance", "drum and bass", "dancehall", "reggaeton", "hip-hop", "hip hop", "rap", "danish hip hop", "dansktop"}

BOERN = {"children's music", "childrens music", "children", "kids", "kids music", "children's", "børnemusik", "børnesange",
         "nursery rhymes", "lullaby", "lullabies", "disney", "barnemusik", "kindermusik", "for kids", "ramasjang"}
BOERN_KUNSTNERE = {"bamses venner", "kaj & andrea", "pinkfong", "cocomelon", "super simple songs", "minimix", "alvilda",
                   "bennys bøger", "katrine lilleøre", "rasmus klump", "gurli gris", "peppa pig", "pjerrot", "onkel reje",
                   "hvalpepatruljen", "paw patrol", "kidz bop kids", "ramasjang", "bluey", "baby shark", "lukas & rasmus",
                   "sigurd barrett", "kaj og andrea", "pippi langstrømpe", "astrid lindgren", "jul på slottet", "cirkeline",
                   "mumitroldene", "bubber", "motor mille", "anders and", "disney"}

# Rentfrow & Goslings fem musikdimensioner (MUSIC-modellen), fundet via ord i tags
FAMILIER = [
    ("Rolig", "mellow", ["chill", "ambient", "lounge", "soft rock", "trip-hop", "downtempo", "acoustic", "lo-fi", "dream pop", "mellow", "piano", "electronica"]),
    ("Jordnær", "unpretentious", ["country", "folk", "dansktop", "schlager", "americana", "singer-songwriter", "christmas", "children"]),
    ("Sofistikeret", "sophisticated", ["classical", "jazz", "blues", "opera", "world", "experimental", "avant-garde", "bossa", "baroque", "contemporary classical", "post-rock", "instrumental", "idm", "neoclassical", "modern classical", "glitch", "drone"]),
    ("Intens", "intense", ["rock", "punk", "metal", "grunge", "hardcore", "alternative", "emo", "post-punk", "shoegaze"]),
    ("Moderne", "contemporary", ["hip-hop", "hip hop", "rap", "dance", "house", "edm", "techno", "funk", "soul", "rnb", "r&b", "reggae", "pop", "trap", "disco"]),
]

# Tags, der ikke siger noget om musikken
STOEJ = {"seen live", "favorites", "favourite", "favorite", "favourites", "my favorite", "spotify", "under 2000 listeners",
         "albums i own", "beautiful", "awesome", "love", "male vocalists", "female vocalists", "male vocalist", "female vocalist",
         "00s", "10s", "90s", "80s", "70s", "60s", "2000s", "2010s", "2020s", "check out", "british", "american", "usa", "uk",
         "swedish", "norwegian", "english", "canadian", "australian", "german", "french", "icelandic", "scandinavian",
         "all", "good", "cool", "best", "amazing", "great", "classic", "favourite artists", "favorite artists"}


def tag_profil(tags):
    """Kunstner -> {tag: vægt} (summerer til 1), uden støj-tags."""
    profil = {}
    for kunstner, liste in tags.items():
        v = {t: c for t, c in liste if t not in STOEJ and len(t) < 40}
        s = sum(v.values())
        profil[kunstner] = {t: c / s for t, c in v.items()} if s else {}
    return profil


def kunstner_maal(profil, kunstner):
    """Valens, energi, fest, børn og MUSIC-familier for én kunstner."""
    p = profil.get(kunstner) or {}
    v = e = w = 0.0
    for t, vaegt in p.items():
        if t in STEMNING:
            v += STEMNING[t][0] * vaegt
            e += STEMNING[t][1] * vaegt
            w += vaegt
    fest = sum(vaegt for t, vaegt in p.items() if t in FEST)
    boern = sum(vaegt for t, vaegt in p.items() if t in BOERN or "children" in t or "børn" in t)
    navn = kunstner.lower()
    if any(b in navn for b in BOERN_KUNSTNERE):
        boern = 1.0
    fam = []
    for _, _, ord_ in FAMILIER:
        fam.append(sum(vaegt for t, vaegt in p.items() if any(o in t for o in ord_)))
    return {"v": v / w if w else None, "e": e / w if w else None, "fest": min(fest * 1.5, 1), "boern": min(boern * 1.5, 1), "fam": fam, "kendt": bool(p)}


# ---------------------------------------------------------------------------
# Analysen
# ---------------------------------------------------------------------------


def _snit(liste):
    return sum(liste) / len(liste) if liste else 0.0


def _sd(liste):
    if len(liste) < 3:
        return 0.0
    m = _snit(liste)
    return math.sqrt(sum((x - m) ** 2 for x in liste) / (len(liste) - 1))


def _klip(x, a=3, b=97):
    return int(round(max(a, min(b, x))))


def vindue_maal(rk, maal):
    """Gennemsnitlige mål for en række scrobbles (kun kunstnere med kendte tags tæller med)."""
    v, e, fest, boern, n_v, n_k = 0.0, 0.0, 0.0, 0.0, 0, 0
    for s in rk:
        m = maal(s[1])
        if m["v"] is not None and m["boern"] < 0.5:  # børnemusik må ikke gøre mig "gladere"
            v += m["v"]
            e += m["e"]
            n_v += 1
        if m["kendt"]:
            fest += m["fest"]
            boern += m["boern"]
            n_k += 1
    return {
        "n": len(rk),
        "v": v / n_v if n_v else None,
        "e": e / n_v if n_v else None,
        "fest": fest / n_k if n_k else 0.0,
        "boern": boern / n_k if n_k else 0.0,
    }


def cosinus(a, b):
    faelles = set(a) & set(b)
    t = sum(a[k] * b[k] for k in faelles)
    na = math.sqrt(sum(x * x for x in a.values()))
    nb = math.sqrt(sum(x * x for x in b.values()))
    return t / (na * nb) if na and nb else 0.0


def tag_vektor(rk, profil):
    vek = Counter()
    for s in rk:
        for t, vaegt in (profil.get(s[1]) or {}).items():
            vek[t] += vaegt
    return vek


def pct(x):
    return int(round(100 * x))


def analyser(spor, tags, nu=None):
    nu = nu or int(time.time())
    spor = [s for s in spor if s[0] <= nu + 600]
    if not spor:
        return {"opdateret": nu, "antal": 0}
    profil = tag_profil(tags)
    cache = {}

    def maal(k):
        if k not in cache:
            cache[k] = kunstner_maal(profil, k)
        return cache[k]

    lok = [lokal(s[0]) for s in spor]
    nu_lok = lokal(nu)
    dag0 = nu_lok.date()

    # --- tidspunkter ---
    ugeur = [[0] * 24 for _ in range(7)]
    ugeur30 = [[0] * 24 for _ in range(7)]
    maaneder = Counter()
    pr_dag = Counter()
    graense30 = nu - 30 * 86400
    for s, d in zip(spor, lok):
        ugeur[d.weekday()][d.hour] += 1
        if s[0] >= graense30:
            ugeur30[d.weekday()][d.hour] += 1
        maaneder["%04d-%02d" % (d.year, d.month)] += 1
        pr_dag[d.date()] += 1

    foerste = lok[0]
    alle_maaneder = []
    a, m = foerste.year, foerste.month
    while (a, m) <= (nu_lok.year, nu_lok.month):
        noegle = "%04d-%02d" % (a, m)
        alle_maaneder.append([noegle, maaneder.get(noegle, 0)])
        a, m = (a + 1, 1) if m == 12 else (a, m + 1)

    start = dag0 - timedelta(days=dag0.weekday() + 7 * 52)  # mandag for 53 uger siden
    dage = [pr_dag.get(start + timedelta(days=i), 0) for i in range((dag0 - start).days + 1)]

    # streak og rekorder
    dage_sorteret = sorted(pr_dag)
    laengste, loeb, forrige = 0, 0, None
    for d in dage_sorteret:
        loeb = loeb + 1 if forrige and (d - forrige).days == 1 else 1
        laengste = max(laengste, loeb)
        forrige = d
    nuv = 0
    d = dag0 if pr_dag.get(dag0) else dag0 - timedelta(days=1)
    while pr_dag.get(d):
        nuv += 1
        d -= timedelta(days=1)
    rekord_dag, rekord_antal = max(pr_dag.items(), key=lambda x: x[1])

    timer = [sum(ugeur[w][h] for w in range(7)) for h in range(24)]
    top_time = max(range(24), key=lambda h: timer[h])
    nat = sum(timer[0:5]) / len(spor)
    morgen = sum(timer[5:9]) / len(spor)
    weekend = sum(sum(ugeur[w]) for w in (5, 6)) / len(spor)

    # --- smag ---
    kunstnere = Counter(s[1] for s in spor)
    kunstnere30 = Counter(s[1] for s in spor if s[0] >= graense30)
    numre30 = Counter((s[1], s[2]) for s in spor if s[0] >= graense30)

    tagsum = Counter()
    pr_aar_tag = defaultdict(Counter)
    pr_aar_n = Counter()
    for s, d in zip(spor, lok):
        p = profil.get(s[1])
        if not p:
            continue
        pr_aar_n[d.year] += 1
        for t, vaegt in p.items():
            tagsum[t] += vaegt
            pr_aar_tag[d.year][t] += vaegt
    toptags = [t for t, _ in tagsum.most_common(40) if t not in BOERN][:12]
    # Genrer gennem årene: hver kunstner får én hovedgenre blandt de 6 største, og vi tæller andelen af numre pr. år
    stroem_tags = toptags[:6]
    hovedgenre = {}
    for k in kunstnere:
        p = profil.get(k) or {}
        bedst = max(stroem_tags, key=lambda t: p.get(t, 0)) if stroem_tags else None
        hovedgenre[k] = bedst if bedst and p.get(bedst, 0) >= 0.04 else None
    pr_aar_genre = defaultdict(Counter)
    pr_aar_alle = Counter()
    for s, d in zip(spor, lok):
        pr_aar_alle[d.year] += 1
        pr_aar_genre[d.year][hovedgenre.get(s[1])] += 1
    aar = [y for y in sorted(pr_aar_alle) if pr_aar_alle[y] >= 100 and pr_aar_n[y] >= 0.3 * pr_aar_alle[y]]  # kun år med nok musik og tags
    stroem = {
        "aar": aar,
        "tags": stroem_tags,
        "andele": [[round(pr_aar_genre[y][t] / pr_aar_alle[y], 4) for t in stroem_tags] for y in aar],
        "antal": [pr_aar_alle[y] for y in aar],
    }
    i_alt_tag = sum(tagsum.values()) or 1

    # --- uger: stemning over tid (til baseline og spredning) ---
    uger = defaultdict(list)
    for s, d in zip(spor, lok):
        iso = d.isocalendar()
        uger["%d-U%02d" % (iso[0], iso[1])].append(s)
    uge_noegler = sorted(uger)
    seneste7 = [s for s in spor if s[0] >= nu - 7 * 86400]
    seneste24 = [s for s in spor if s[0] >= nu - 86400]
    # Til stemning, mængde og lighed tæller børnenes musik ikke med
    voksen7 = [s for s in seneste7 if maal(s[1])["boern"] < 0.5]
    basis_spor = [s for s in spor if nu - 400 * 86400 <= s[0] < nu - 7 * 86400] or [s for s in spor if s[0] < nu - 7 * 86400] or spor

    uge_maal = []
    for k in uge_noegler[-110:-1]:  # uden den igangværende uge
        if len(uger[k]) >= 20:
            m = vindue_maal(uger[k], maal)
            m["uge"] = k
            m["nye"] = 0
            uge_maal.append(m)
    # opdagelseslyst pr. uge: andel lytninger på kunstnere, der var nye den uge
    set_foer = set()
    nye_pr_uge = {}
    for k in uge_noegler:
        rk = uger[k]
        nye_pr_uge[k] = sum(1 for s in rk if s[1] not in set_foer) / len(rk)
        set_foer.update(s[1] for s in rk)
    for m in uge_maal:
        m["nye"] = nye_pr_uge[m["uge"]]

    def fordeling(felt):
        vaerdier = [m[felt] for m in uge_maal if m.get(felt) is not None]
        return _snit(vaerdier), _sd(vaerdier), vaerdier

    basis = vindue_maal(basis_spor, maal)
    uge7 = vindue_maal(seneste7, maal)
    doegn = vindue_maal(seneste24, maal)
    kendte_foer = set(s[1] for s in spor if s[0] < nu - 7 * 86400)
    nye7 = sum(1 for s in seneste7 if s[1] not in kendte_foer) / len(seneste7) if seneste7 else 0

    def z(felt, vaerdi):
        snit, sd, _ = fordeling(felt)
        if vaerdi is None or sd == 0:
            return 0.0
        return (vaerdi - snit) / sd

    zv, ze = z("v", uge7["v"]), z("e", uge7["e"])
    zn = z("n", len(voksen7))
    znye = (nye7 - fordeling("nye")[0]) / (fordeling("nye")[1] or 1)

    # Ligner ugens musik den sædvanlige? Tag-profil (genrer) og stemning vægtes sammen.
    lighed_tags = cosinus(tag_vektor(voksen7, profil), tag_vektor(basis_spor, profil)) if voksen7 else 0
    afstand = math.hypot(uge7["v"] - basis["v"], uge7["e"] - basis["e"]) if uge7["v"] is not None and basis["v"] is not None else 0
    # For få lytninger med kendte genrer giver ingen meningsfuld sammenligning
    kendte7 = sum(1 for s in voksen7 if profil.get(s[1]))
    match = _klip(100 * (0.75 * lighed_tags + 0.25 * max(0, 1 - afstand * 2.5)), 0, 100) if kendte7 >= 15 else None

    # gentagelser: samme nummer mange gange inden for et døgn
    gentaget = Counter((s[1], s[2]) for s in seneste24).most_common(1)
    gentaget7 = Counter((s[1], s[2]) for s in seneste7).most_common(1)

    # fest: aftener/nætter (18-05) inden for de sidste 36 timer
    fest_rk = [s for s, d in zip(spor, lok) if s[0] >= nu - 36 * 3600 and (d.hour >= 18 or d.hour < 5)]
    fest_m = vindue_maal(fest_rk, maal)
    aften_antal = []
    for dg, rk in _aftener(spor, lok).items():
        aften_antal.append(len(rk))
    aften_antal.sort()
    p90 = aften_antal[int(len(aften_antal) * 0.9)] if aften_antal else 30

    signaler = []
    eksempel = lambda rk, f: _eksempel_kunstner(rk, maal, f)
    if seneste7 and (uge7["boern"] >= max(0.12, basis["boern"] * 3 + 0.04) or (len(seneste24) >= 8 and doegn["boern"] >= max(0.3, basis["boern"] * 4))):
        doegn_vinder = len(seneste24) >= 8 and doegn["boern"] > uge7["boern"]
        andel = doegn["boern"] if doegn_vinder else uge7["boern"]
        signaler.append({"type": "boern", "titel": "Børnene har overtaget kontoen",
                         "tekst": "%d %% børnemusik %s mod normalt %d %%. %s lyder ikke som noget, jeg selv har sat på." % (
                             pct(andel), "det seneste døgn" if doegn_vinder else "den seneste uge", pct(basis["boern"]),
                             eksempel(seneste24 if doegn_vinder else seneste7, "boern") or "Noget"),
                         "styrke": round(andel, 2)})
    if len(fest_rk) >= max(25, p90) and fest_m["fest"] >= max(0.25, basis["fest"] * 1.4):
        signaler.append({"type": "fest", "titel": "Der har været fest",
                         "tekst": "%d numre i løbet af aftenen og natten, og %d %% af dem var festmusik (normalt %d %%)." % (len(fest_rk), pct(fest_m["fest"]), pct(basis["fest"])),
                         "styrke": round(fest_m["fest"], 2)})
    elif len(fest_rk) >= max(40, p90 * 1.3):
        signaler.append({"type": "fest", "titel": "Lang aften med musik",
                         "tekst": "%d numre i løbet af aftenen og natten. Det er mere end på 9 ud af 10 aftener." % len(fest_rk), "styrke": 0.5})
    if uge7["v"] is not None and uge7["n"] >= 25:
        if zv <= -1.0:
            signaler.append({"type": "trist", "titel": "Lidt melankolsk for tiden",
                             "tekst": "Ugens musik er mørkere end normalt (stemning %+d mod %+d). %s" % (pct(uge7["v"]), pct(basis["v"]),
                                     ("Og \"%s\" har kørt på repeat." % gentaget7[0][0][1]) if gentaget7 and gentaget7[0][1] >= 8 else "Måske bare novembervejr."),
                             "styrke": round(-zv, 2)})
        elif zv >= 1.0:
            signaler.append({"type": "glad", "titel": "Gladere end jeg plejer",
                             "tekst": "Ugens musik er lysere og mere opløftende end normalt (stemning %+d mod %+d)." % (pct(uge7["v"]), pct(basis["v"])),
                             "styrke": round(zv, 2)})
        if ze >= 1.2:
            signaler.append({"type": "energi", "titel": "Fuld knald på",
                             "tekst": "Mere energi i ørerne end normalt. Træning, deadline eller oprydning?", "styrke": round(ze, 2)})
        elif ze <= -1.2:
            signaler.append({"type": "rolig", "titel": "Skruet ned for tempoet",
                             "tekst": "Roligere musik end normalt. Fordybelse, ferie eller bare træt?", "styrke": round(-ze, 2)})
    if gentaget and gentaget[0][1] >= 6:
        (k, nr), antal = gentaget[0]
        signaler.append({"type": "repeat", "titel": "På repeat",
                         "tekst": "\"%s\" med %s er spillet %d gange det seneste døgn." % (nr, k, antal), "styrke": min(1, antal / 15)})
    if znye >= 1.5 and len(seneste7) >= 20:
        signaler.append({"type": "ny", "titel": "På opdagelse",
                         "tekst": "%d %% af ugens lytninger er kunstnere, jeg aldrig har hørt før." % pct(nye7), "styrke": round(znye, 2)})
    if zn <= -1.3 or (seneste7 and len(voksen7) < 0.35 * fordeling("n")[0]):
        signaler.append({"type": "stille", "titel": "Stille uge",
                         "tekst": "Kun %d numre de sidste 7 dage. Travlt, eller er der bare stille derhjemme?" % len(voksen7), "styrke": round(-zn, 2)})
    elif zn >= 1.5:
        signaler.append({"type": "meget", "titel": "Musik hele tiden",
                         "tekst": "%d numre de sidste 7 dage. Det er usædvanlig meget, selv for mig." % len(voksen7), "styrke": round(zn, 2)})

    # De sjoveste/tydeligste forklaringer vinder, derefter den stærkeste afvigelse
    prioritet = {"boern": 0, "fest": 1, "trist": 2, "glad": 2, "repeat": 3}
    signaler.sort(key=lambda s: (prioritet.get(s["type"], 4), -s["styrke"]))
    vigtigst = signaler[0] if signaler else None
    if not seneste7:
        overskrift, tekst = "Helt stille", "Ingen musik de sidste 7 dage. Enten er der travlt, eller også har jeg glemt at scrobble."
    elif vigtigst:
        overskrift, tekst = vigtigst["titel"], vigtigst["tekst"]
    else:
        overskrift = "Helt mig selv"
        tekst = "Ugens musik ligner det, jeg plejer at høre. Ingen tegn på fest, tristhed eller børn ved roret."

    # --- "personlighed" (for sjov, men med lidt forskning bag: Rentfrow & Gosling 2003) ---
    fam_sum = [0.0] * len(FAMILIER)
    n_kendt = 0
    for s in basis_spor:
        mm = maal(s[1])
        if mm["kendt"]:
            n_kendt += 1
            for i, x in enumerate(mm["fam"]):
                fam_sum[i] += x
    fam = [x / n_kendt if n_kendt else 0 for x in fam_sum]
    fam_total = sum(fam) or 1
    fam_andel = [x / fam_total for x in fam]
    entropi = -sum((c / i_alt_tag) * math.log(c / i_alt_tag) for c in tagsum.values() if c > 0) / math.log(max(2, len(tagsum)))
    top10_andel = sum(c for _, c in kunstnere.most_common(10)) / len(spor)
    nye_snit = fordeling("nye")[0]
    # regelmæssighed: hvor ens ligner ugernes døgnrytme hinanden
    uge_rytmer = []
    for k in uge_noegler[-52:]:
        r = Counter(lokal(s[0]).hour for s in uger[k])
        uge_rytmer.append({h: r[h] for h in range(24)})
    samlet_rytme = {h: timer[h] for h in range(24)}
    rytme = _snit([cosinus(r, samlet_rytme) for r in uge_rytmer]) if uge_rytmer else 0.5
    bv = basis["v"] or 0
    be = basis["e"] or 0
    trist_andel = sum(1 for s in basis_spor if (maal(s[1])["v"] or 0) < -0.3) / len(basis_spor)

    aabenhed = 35 + 60 * (fam_andel[2] + 0.6 * fam_andel[3]) + 40 * (entropi - 0.5) + 60 * (nye_snit - 0.08)
    ekstro = 45 + 70 * (fam_andel[4] - 0.25) + 40 * be + 60 * (weekend - 2 / 7) + 50 * (basis["fest"] - 0.1)
    venlig = 50 + 40 * bv + 50 * (fam_andel[1] + fam_andel[0] - 0.25) - 30 * (fam_andel[3] - 0.25)
    samvit = 45 + 60 * (rytme - 0.7) + 40 * fam_andel[1] - 80 * (nat - 0.05) + 50 * (morgen - 0.08)
    foelsom = 40 + 90 * (trist_andel - 0.15) + 60 * (nat - 0.05) - 30 * bv
    personlighed = [
        {"navn": "Åbenhed", "score": _klip(aabenhed), "tekst": _trait_tekst(aabenhed, "Nysgerrig og eventyrlysten. Sofistikeret og intens musik og mange forskellige genrer hænger sammen med åbenhed.", "Ved, hvad jeg kan lide, og holder mig til det.")},
        {"navn": "Udadvendthed", "score": _klip(ekstro), "tekst": _trait_tekst(ekstro, "Energisk, rytmisk musik og meget weekendlytning tyder på et socialt menneske.", "Mere stue end dansegulv. Musikken er til mig selv.")},
        {"navn": "Venlighed", "score": _klip(venlig), "tekst": _trait_tekst(venlig, "Varm, melodisk og opløftende musik hænger sammen med venlighed.", "Gerne lidt kant og mørke i musikken.")},
        {"navn": "Struktur", "score": _klip(samvit), "tekst": _trait_tekst(samvit, "Faste lyttevaner fra uge til uge og ikke for mange sene nætter.", "Musikken kommer, når den kommer. Også kl. 2 om natten.")},
        {"navn": "Følsomhed", "score": _klip(foelsom), "tekst": _trait_tekst(foelsom, "Musikken bruges til at mærke følelserne, også de tunge.", "Musikken er mest til at holde humøret oppe.")},
    ]
    kronotype = "Natteravn" if nat > 0.08 or top_time >= 22 or top_time < 3 else ("Morgenfugl" if morgen > 0.12 or 5 <= top_time < 10 else "Dagmenneske")

    # stemningskort: baseline + de seneste 12 uger
    trail = [{"uge": m["uge"], "v": round(m["v"], 3), "e": round(m["e"], 3), "n": m["n"]} for m in uge_maal[-12:] if m["v"] is not None]
    if uge7["v"] is not None and kendte7 >= 15:
        trail.append({"uge": "nu", "v": round(uge7["v"], 3), "e": round(uge7["e"], 3), "n": uge7["n"]})

    aar_lyttet = (nu - spor[0][0]) / (365.25 * 86400)
    return {
        "opdateret": nu,
        "antal": len(spor),
        "foerste": spor[0][0],
        "kunstnere": len(kunstnere),
        "numre": len(set((s[1], s[2]) for s in spor)),
        "pr_dag": round(len(spor) / max(1, (dag0 - foerste.date()).days + 1), 1),
        "aar": round(aar_lyttet, 1),
        "ugeur": ugeur,
        "ugeur30": ugeur30,
        "maaneder": alle_maaneder,
        "dage": {"start": start.isoformat(), "antal": dage},
        "rekorder": {
            "streak": laengste, "streak_nu": nuv, "dag": rekord_dag.isoformat(), "dag_antal": rekord_antal,
            "top_time": top_time, "nat": round(nat, 3), "weekend": round(weekend, 3), "kronotype": kronotype,
        },
        "topkunstnere": [[k, c] for k, c in kunstnere.most_common(10)],
        "topkunstnere30": [[k, c] for k, c in kunstnere30.most_common(10)],
        "topnumre30": [[k, n, c] for (k, n), c in numre30.most_common(5)],
        "toptags": [[t, round(tagsum[t] / i_alt_tag, 4)] for t in toptags],
        "genrer_aar": stroem,
        "familier": [[navn, round(a, 3)] for (navn, _, _), a in zip(FAMILIER, fam_andel)],
        "stemning": {
            "basis": {"v": round(bv, 3), "e": round(be, 3)},
            "spredning": {"v": round(fordeling("v")[1], 3), "e": round(fordeling("e")[1], 3)},
            "uger": trail,
        },
        "personlighed": personlighed,
        "vurdering": {
            "overskrift": overskrift,
            "tekst": tekst,
            "match": match,
            "signaler": signaler[:4],
            "uge": {"n": uge7["n"], "v": _r(uge7["v"]), "e": _r(uge7["e"]), "fest": round(uge7["fest"], 3), "boern": round(uge7["boern"], 3), "nye": round(nye7, 3)},
            "normalt": {"n": round(fordeling("n")[0]), "v": _r(basis["v"]), "e": _r(basis["e"]), "fest": round(basis["fest"], 3), "boern": round(basis["boern"], 3), "nye": round(nye_snit, 3)},
        },
        "tags_daekning": round(sum(1 for s in spor if profil.get(s[1])) / len(spor), 3),
    }


def _r(x):
    return round(x, 3) if x is not None else None


def _trait_tekst(score, hoej, lav):
    return hoej if score >= 50 else lav


def _aftener(spor, lok):
    """Gruppér scrobbles kl. 18-05 efter den aften, de hører til."""
    res = defaultdict(list)
    for s, d in zip(spor, lok):
        if d.hour >= 18:
            res[d.date()].append(s)
        elif d.hour < 5:
            res[d.date() - timedelta(days=1)].append(s)
    return res


def _eksempel_kunstner(rk, maal, felt):
    c = Counter(s[1] for s in rk if maal(s[1])[felt] >= 0.5)
    return c.most_common(1)[0][0] if c else None


# ---------------------------------------------------------------------------
# Eksempeldata til lokal udvikling (opdigtet, men realistisk nok til at teste graferne og vurderingerne)
# ---------------------------------------------------------------------------

EKS_KUNSTNERE = [
    ("Sort Sol", ["rock", "danish", "post-punk", "alternative"], 1.0),
    ("Gnags", ["danish", "rock", "pop"], .8),
    ("Bon Iver", ["indie", "folk", "singer-songwriter", "melancholic"], .9),
    ("Massive Attack", ["trip-hop", "electronic", "chillout"], .7),
    ("Sigur Rós", ["post-rock", "ambient", "icelandic", "atmospheric"], .6),
    ("Medina", ["pop", "dance", "danish", "electropop"], .5),
    ("Gilli", ["danish hip hop", "hip-hop", "rap"], .5),
    ("Radiohead", ["alternative", "rock", "experimental", "melancholic"], .9),
    ("Nina Simone", ["jazz", "soul", "blues"], .4),
    ("Daft Punk", ["electronic", "house", "dance", "party"], .5),
    ("Phoebe Bridgers", ["indie", "singer-songwriter", "sad", "folk"], .5),
    ("Tv-2", ["danish", "pop", "rock"], .6),
    ("Kashmir", ["alternative", "rock", "danish"], .5),
    ("Lukas Graham", ["pop", "soul", "danish"], .3),
    ("Robyn", ["pop", "electropop", "dance", "happy"], .4),
    ("Johann Johannsson", ["classical", "ambient", "piano"], .3),
    ("The National", ["indie rock", "melancholic", "alternative"], .6),
    ("Bamses Venner", ["children's music", "danish"], .0),
    ("Pinkfong", ["children's music", "kids"], .0),
    ("Avicii", ["edm", "house", "dance", "party"], .3),
]


def lav_eksempel():
    rnd = random.Random(42)
    nu = int(time.time())
    start = nu - int(9.5 * 365 * 86400)
    spor = []
    tags = {k: [[t, 100 - 10 * i] for i, t in enumerate(tt)] for k, tt, _ in EKS_KUNSTNERE}
    for i in range(80):
        k = "Opdagelse %d" % i
        tags[k] = [[t, 100] for t in rnd.sample(["indie", "pop", "electronic", "folk", "jazz", "rock", "ambient", "hip-hop"], 2)]
    dag = start - start % 86400
    while dag < nu:
        alder = (nu - dag) / 86400
        d = lokal(dag)
        weekend = d.weekday() >= 5
        n = max(0, int(rnd.gauss(28 if weekend else 22, 12) * (0.6 + 0.4 * min(1, (3400 - alder) / 1500 + 0.4))))
        for _ in range(n):
            h = rnd.choice([7, 8, 8, 9, 12, 15, 16, 17, 17, 20, 21, 21, 22, 22, 23, 0] if not weekend else [10, 11, 13, 15, 17, 20, 21, 22, 23, 23, 0, 1])
            t = dag + h * 3600 + rnd.randint(0, 3599) - 3600
            vaegte = [w + (0.4 if (k == "Radiohead" and alder > 2000) else 0) for k, _, w in EKS_KUNSTNERE]
            if rnd.random() < 0.07:
                k = "Opdagelse %d" % rnd.randint(0, 79)
            else:
                k = rnd.choices([k for k, _, _ in EKS_KUNSTNERE], vaegte)[0]
            # sidste 4 dage: børnene har fået fat i telefonen om eftermiddagen
            if alder < 4 and 15 <= h <= 18 and rnd.random() < 0.6:
                k = rnd.choice(["Bamses Venner", "Pinkfong"])
            spor.append((t, k, "Nummer %d" % rnd.randint(1, 14), ""))
        # en fest for to uger siden
        if 13 < alder < 14:
            for j in range(60):
                spor.append((dag + 21 * 3600 + j * 200, rnd.choice(["Daft Punk", "Avicii", "Medina", "Robyn"]), "Festnummer %d" % j, ""))
        dag += 86400
    return analyser(spor, tags, nu)


# ---------------------------------------------------------------------------


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("kommando", choices=["opdater", "analyser", "importer", "eksempel"])
    ap.add_argument("--data", default="musikdata", help="mappe med historik/, tags.json og tilstand.json")
    ap.add_argument("--ud", default="musikdata/musik-indsigt.json", help="hvor JSON til forsiden skrives")
    ap.add_argument("--csv", nargs="*", default=[], help="CSV-filer til importer")
    ap.add_argument("--tidsbudget", type=int, default=900, help="sekunder til at hente fra Last.fm")
    ap.add_argument("--maks-tags", type=int, default=1500, help="maks. antal kunstnere at slå tags op for pr. kørsel")
    a = ap.parse_args()

    if a.kommando == "eksempel":
        skriv_json(a.ud, lav_eksempel(), kompakt=True)
        print("Skrev", a.ud)
        return

    spor = laes_historik(a.data)
    tags = laes_json(os.path.join(a.data, "tags.json"), {})
    tilstand = laes_json(os.path.join(a.data, "tilstand.json"), {})
    mbids = laes_json(os.path.join(a.data, "mbids.json"), {})
    print("Historik: %d lytninger, tags for %d kunstnere" % (len(spor), len(tags)))

    # CSV'er lagt i import/ (eller givet med --csv) bliver læst ind og derefter fjernet
    csv_filer = list(a.csv) + sorted(glob.glob(os.path.join(a.data, "import", "*.csv")))
    for sti in csv_filer:
        nye = importer_csv(sti)
        print("Importerede %d scrobbles fra %s" % (len(nye), sti))
        spor = sorted(set(spor) | set(nye))
        if os.path.dirname(os.path.abspath(sti)) == os.path.abspath(os.path.join(a.data, "import")):
            os.remove(sti)

    if a.kommando == "opdater":
        deadline = time.time() + a.tidsbudget
        nye = hent_scrobbles(spor, tilstand, mbids, deadline)
        print("Hentede %d nye lytninger%s" % (len(nye), " (fortsætter næste gang)" if tilstand.get("hul") else ""))
        spor = sorted(set(spor) | set(nye))
        # Genrerne får mindst 5 minutter, også når hentningen har brugt hele budgettet
        hent_tags(spor, tags, mbids, max(deadline, time.time() + 300), a.maks_tags)

    if a.kommando in ("opdater", "importer") or csv_filer:
        skriv_historik(a.data, spor)
        skriv_json(os.path.join(a.data, "tags.json"), tags)
        skriv_json(os.path.join(a.data, "mbids.json"), mbids)
        skriv_json(os.path.join(a.data, "tilstand.json"), tilstand)

    resultat = analyser(spor, tags)
    resultat["henter_stadig"] = bool(tilstand.get("hul"))
    skriv_json(a.ud, resultat, kompakt=True)
    print("Skrev %s: %s" % (a.ud, resultat.get("vurdering", {}).get("overskrift")))


if __name__ == "__main__":
    main()
