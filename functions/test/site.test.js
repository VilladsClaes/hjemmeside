"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const siteRoot = path.resolve(__dirname, "../..");
const htmlFiles = fs.readdirSync(siteRoot).filter((file) => file.endsWith(".html"));
const htmlByFile = new Map(htmlFiles.map((file) => [file, fs.readFileSync(path.join(siteRoot, file), "utf8")]));

function decodeHtml(value) {
  return value.replace(/&amp;/g, "&").replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}

test("local links resolve to files and anchors on every page", () => {
  const anchorsByFile = new Map();
  for (const [file, html] of htmlByFile) {
    const anchors = new Set(Array.from(html.matchAll(/\bid=["']([^"']+)["']/g), (match) => match[1]));
    anchorsByFile.set(file, anchors);
  }

  const filterStates = new Set(["projekter", "cv", "sprog", "undervisning", "live", "ui"]);
  const failures = [];
  for (const [file, html] of htmlByFile) {
    for (const [, rawHref] of html.matchAll(/\bhref=["']([^"']+)["']/g)) {
      const href = decodeHtml(rawHref.trim());
      if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href)) continue;
      const url = new URL(href, `https://site.test/${file}`);
      if (url.origin !== "https://site.test") continue;
      const target = decodeURIComponent(url.pathname.slice(1) || "index.html");
      if (!fs.existsSync(path.join(siteRoot, target))) {
        failures.push(`${file}: missing file ${target} (${href})`);
        continue;
      }
      if (!url.hash || url.hash === "#") continue;
      const filterState = /^#vis-(.+)$/.exec(url.hash);
      if (filterState && filterStates.has(filterState[1])) continue;
      const targetFile = target.endsWith(".html") ? target : `${target}/index.html`;
      const targetHtml = htmlByFile.get(targetFile);
      if (targetHtml && !anchorsByFile.get(targetFile)?.has(decodeURIComponent(url.hash.slice(1)))) {
        failures.push(`${file}: missing anchor ${url.hash} in ${targetFile}`);
      }
    }
  }
  assert.deepEqual(failures, []);
});

test("page IDs are unique and the playground's published count matches its cards", () => {
  for (const [file, html] of htmlByFile) {
    const ids = Array.from(html.matchAll(/\bid=["']([^"']+)["']/g), (match) => match[1]);
    assert.equal(new Set(ids).size, ids.length, `${file} has duplicate IDs`);
  }
  const playground = htmlByFile.get("legeplads.html");
  assert.equal((playground.match(/<article class="experiment\b/g) || []).length, 122);
  assert.match(playground, /122 små eksperimenter/);
});
