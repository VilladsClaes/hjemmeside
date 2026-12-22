// Familie-bogen: minder, tanker og idéer om familien. Gemmes kun i denne
// browser (localStorage, nøglen "familie-bogen") — ingen konto, intet sendes
// nogen steder. Første besøg viser tre eksempel-opslag; så snart du selv
// tilføjer eller sletter noget, er det dine egne data.
(function () {
  var STORAGE_KEY = "familie-bogen";
  var TYPES = { minde: "Minde", tanke: "Tanke", ide: "Idé" };

  var form = document.querySelector("[data-fam-form]");
  var list = document.querySelector("[data-fam-list]");
  var status = document.querySelector("[data-fam-status]");
  var count = document.querySelector("[data-fam-count]");
  var filterButtons = document.querySelectorAll("[data-fam-filter]");
  if (!form || !list) return;

  var titleInput = form.querySelector("#fam-title");
  var textInput = form.querySelector("#fam-text");

  var DEFAULTS = [
    { type: "minde", title: "Ramsløg i skoven", text: "En lørdag i maj, hvor hele familien plukkede ramsløg, og vi lavede pesto til hele sommeren bagefter." },
    { type: "tanke", title: "Travlheden er en god slags travlhed", text: "Liann skriver speciale, drengene vokser, og jeg tager de små ting i huset. Det er travlt, men det er den rigtige slags travlt." },
    { type: "ide", title: "Sheltertur før højsæsonen", text: "Book en shelterplads i maj eller juni, pak let, tag pølser og kakao med – selv én overnatning bliver et minde." }
  ];

  function makeId() {
    return typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : String(Date.now()) + Math.random().toString(16).slice(2);
  }

  function pad(n) { return String(n).padStart(2, "0"); }

  function todayStamp() {
    var now = new Date();
    return now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate());
  }

  function formatDate(stamp) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(stamp || "");
    if (!m) return "";
    var months = ["januar", "februar", "marts", "april", "maj", "juni", "juli", "august", "september", "oktober", "november", "december"];
    var month = months[parseInt(m[2], 10) - 1] || "";
    return parseInt(m[3], 10) + ". " + month + " " + m[1];
  }

  function loadEntries() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (e) {}
    return DEFAULTS.map(function (item) {
      return { id: makeId(), type: item.type, title: item.title, text: item.text, date: todayStamp() };
    });
  }

  function saveEntries() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(entries)); } catch (e) {}
  }

  var entries = loadEntries();
  var activeFilter = "alle";

  function render() {
    list.replaceChildren();
    var visible = entries.filter(function (entry) {
      return activeFilter === "alle" || entry.type === activeFilter;
    });
    // Nyeste øverst
    visible = visible.slice().reverse();

    if (!visible.length) {
      var empty = document.createElement("li");
      empty.className = "fam-empty";
      empty.textContent = entries.length
        ? "Ingen opslag i den kategori endnu."
        : "Bogen er tom lige nu — skriv det første minde, den første tanke eller idé her ved siden af.";
      list.appendChild(empty);
    }

    visible.forEach(function (entry) {
      var li = document.createElement("li");
      li.className = "fam-entry";
      li.setAttribute("data-type", entry.type);

      var top = document.createElement("div");
      top.className = "fam-entry-top";

      var badge = document.createElement("span");
      badge.className = "fam-badge";
      badge.textContent = TYPES[entry.type] || "Minde";

      var right = document.createElement("div");
      right.style.display = "flex";
      right.style.alignItems = "center";
      right.style.gap = "10px";

      var date = document.createElement("span");
      date.className = "fam-date";
      date.textContent = formatDate(entry.date);

      var del = document.createElement("button");
      del.type = "button";
      del.className = "fam-entry-delete";
      del.setAttribute("aria-label", "Slet opslaget" + (entry.title ? ": " + entry.title : ""));
      del.textContent = "×";
      del.addEventListener("click", function () {
        entries = entries.filter(function (other) { return other.id !== entry.id; });
        saveEntries();
        render();
        if (status) status.textContent = "Opslaget blev slettet.";
      });

      right.appendChild(date);
      right.appendChild(del);
      top.appendChild(badge);
      top.appendChild(right);
      li.appendChild(top);

      if (entry.title) {
        var h4 = document.createElement("h4");
        h4.textContent = entry.title;
        li.appendChild(h4);
      }

      var p = document.createElement("p");
      p.textContent = entry.text;
      li.appendChild(p);

      list.appendChild(li);
    });

    if (count) {
      var c = entries.length;
      count.textContent = c === 0 ? "Ingen opslag endnu" : c + (c === 1 ? " opslag" : " opslag");
    }
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    var text = textInput.value.trim();
    if (!text) {
      textInput.focus();
      return;
    }
    var type = (form.querySelector("input[name='fam-type']:checked") || {}).value || "minde";
    entries.push({
      id: makeId(),
      type: type,
      title: titleInput.value.trim(),
      text: text,
      date: todayStamp()
    });
    saveEntries();
    activeFilter = "alle";
    filterButtons.forEach(function (btn) {
      btn.setAttribute("aria-pressed", btn.getAttribute("data-fam-filter") === "alle" ? "true" : "false");
    });
    render();
    form.reset();
    if (status) status.textContent = "Gemte " + (TYPES[type] || "opslag").toLowerCase() + "et i bogen.";
    textInput.focus();
  });

  filterButtons.forEach(function (btn) {
    btn.addEventListener("click", function () {
      activeFilter = btn.getAttribute("data-fam-filter");
      filterButtons.forEach(function (other) {
        other.setAttribute("aria-pressed", other === btn ? "true" : "false");
      });
      render();
    });
  });

  render();
})();
