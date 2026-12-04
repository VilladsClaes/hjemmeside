// Kort med min placering lige nu (forsidens #live-afstand-sektion).
//
// Positionen kommer fra telefonen: OwnTracks sender sin GPS-position til
// api/placering.ashx med POST, og samme fil svarer med den seneste position som
// JSON. Der er hverken Firebase, konto eller API-nøgle involveret — kun
// webhotellets egen ASP.NET-handler. Kortet tegnes med Leaflet og fliser fra
// OpenStreetMap.

// Vil du hellere følge mig direkte i Google Maps? Sæt dette til dit
// "del placering live"-link fra Google Maps-appen (Placering → Del placering →
// Del via link). Er det tomt, bliver knappen i stedet en mail-anmodning om at
// få linket — det virker uden opsætning.
const GOOGLE_MAPS_DELINGSLINK = "";

const KONTAKT_MAIL = "villadsclaes@gmail.com";
const KORT_URL = "api/placering.ashx";

konfigurerAbonnement();

const widget = document.querySelector("[data-placering]");

if (widget) {
  start(widget);
}

// ---------- Abonnér via Google Maps ----------

function konfigurerAbonnement() {
  const link = document.querySelector("[data-follow-link]");
  const note = document.querySelector("[data-follow-note]");
  if (!link) return;

  if (GOOGLE_MAPS_DELINGSLINK) {
    link.href = GOOGLE_MAPS_DELINGSLINK;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "Følg mig i Google Maps";
    if (note) {
      note.textContent = "Linket åbner min live-deling i Google Maps-appen eller i browseren.";
    }
    return;
  }

  const emne = encodeURIComponent("Anmodning: følg din placering i Google Maps");
  const krop = encodeURIComponent(
    "Hej Villads!\n\nJeg vil gerne følge din placering live i Google Maps. Kan du sende mig dit delingslink?\n\nHilsen"
  );
  link.href = "mailto:" + KONTAKT_MAIL + "?subject=" + emne + "&body=" + krop;
  if (note) {
    note.textContent = "Anmodningen sendes som en mail, så jeg kan sende dig mit Google Maps-link tilbage.";
  }
}

// ---------- Kortet ----------

function start(root) {
  const mapEl = root.querySelector("[data-location-map]");
  const noteEl = root.querySelector("[data-location-note]");
  const statusEl = root.querySelector("[data-location-status]");
  const refreshBtn = root.querySelector("[data-location-refresh]");
  const mapsLink = root.querySelector("[data-location-maps-link]");

  let kort = null;
  let markoer = null;
  let praecision = null;
  let flyttetAfBesogende = false;
  let henter = false;
  let synlig = false;

  if (refreshBtn) {
    refreshBtn.addEventListener("click", function () {
      flyttetAfBesogende = false;
      hent();
    });
  }

  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (entries) {
      synlig = entries.some(function (e) {
        return e.isIntersecting;
      });
    }, { rootMargin: "150px" }).observe(root);
  } else {
    synlig = true;
  }

  // Holder kortet friskt, så længe det er synligt på skærmen.
  setInterval(function () {
    if (!synlig || document.visibilityState !== "visible" || henter) return;
    hent();
  }, 60000);

  hent();

  async function hent() {
    if (henter) return;
    henter = true;
    if (refreshBtn) refreshBtn.disabled = true;
    visStatus("Henter min placering …");

    try {
      const svar = await fetch(KORT_URL, { cache: "no-store" });
      if (!svar.ok) throw new Error("HTTP " + svar.status);
      const data = (await svar.json()) || {};

      if (data.status === "unavailable" || !Number.isFinite(data.lat) || !Number.isFinite(data.lng)) {
        skjulKort();
        if (mapsLink) mapsLink.hidden = true;
        visNote(
          data.fejl ||
            "Telefonen har ikke sendt sin position endnu — prikken dukker op her, så snart den gør."
        );
        visStatus("");
        return;
      }

      tegnKort(data);

      if (data.status === "stale") {
        visNote("Prikken viser, hvor jeg sidst var.");
        visStatus("Sidst opdateret " + alder(data.updatedMinutesAgo) + " — jeg deler ikke lige nu.");
      } else {
        visNote("");
        visStatus("Opdateret " + alder(data.updatedMinutesAgo) + ".");
      }
    } catch (fejl) {
      if (!kort) {
        visNote("Kortet kunne ikke hentes lige nu. Prøv igen om lidt.");
      }
      visStatus("Kunne ikke hente min placering lige nu.");
    } finally {
      henter = false;
      if (refreshBtn) refreshBtn.disabled = false;
    }
  }

  function tegnKort(data) {
    visGoogleMapsLink(data.lat, data.lng);

    if (typeof window.L === "undefined") {
      // Leaflet blev ikke hentet (fx blokeret af en annonceblokering). Så
      // henviser vi hellere til Google Maps end at vise et tomt felt.
      skjulKort();
      visNote("Kortet kunne ikke tegnes her, men du kan se min placering i Google Maps.");
      return;
    }

    mapEl.hidden = false;

    if (!kort) {
      // På touch-skærme slås træk fra, så kortet ikke stjæler sidens rulning.
      const touch = window.L.Browser && window.L.Browser.mobile;
      kort = window.L.map(mapEl, { scrollWheelZoom: false, dragging: !touch }).setView(
        [data.lat, data.lng],
        15
      );

      window.L
        .tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution:
            '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-bidragydere',
        })
        .addTo(kort);

      markoer = window.L.circleMarker([data.lat, data.lng], {
        radius: 9,
        color: "#ffffff",
        weight: 3,
        fillColor: "#cf6f58",
        fillOpacity: 1,
      })
        .addTo(kort)
        .bindTooltip("Mig, lige nu");

      praecision = window.L.circle([data.lat, data.lng], {
        radius: 40,
        color: "#2f5d73",
        weight: 1,
        fillColor: "#2f5d73",
        fillOpacity: 0.12,
      }).addTo(kort);

      kort.on("dragstart", function () {
        flyttetAfBesogende = true;
      });

      // Kortet bliver ofte klar, før sektionen er rullet ind i billedet.
      window.setTimeout(function () {
        kort.invalidateSize();
      }, 250);
    }

    const punkt = [data.lat, data.lng];
    markoer.setLatLng(punkt);
    praecision
      .setLatLng(punkt)
      .setRadius(Number.isFinite(data.accuracyMeters) ? Math.max(data.accuracyMeters, 20) : 40);

    if (!flyttetAfBesogende) {
      kort.setView(punkt, kort.getZoom() < 14 ? 15 : kort.getZoom());
    }
    kort.invalidateSize();
  }

  function skjulKort() {
    mapEl.hidden = true;
  }

  function visGoogleMapsLink(lat, lng) {
    if (!mapsLink) return;
    mapsLink.href = "https://www.google.com/maps?q=" + lat + "," + lng;
    mapsLink.hidden = false;
  }

  function visNote(tekst) {
    if (!noteEl) return;
    noteEl.textContent = tekst || "";
    noteEl.hidden = !tekst;
  }

  function visStatus(tekst) {
    if (statusEl) statusEl.textContent = tekst || "";
  }
}

function alder(minutter) {
  const min = Number(minutter);
  if (!Number.isFinite(min) || min <= 0) return "lige nu";
  if (min === 1) return "for 1 minut siden";
  if (min < 60) return "for " + min + " minutter siden";
  const timer = Math.round(min / 60);
  if (timer === 1) return "for 1 time siden";
  if (timer < 24) return "for " + timer + " timer siden";
  const dage = Math.round(timer / 24);
  return dage === 1 ? "for 1 dag siden" : "for " + dage + " dage siden";
}
