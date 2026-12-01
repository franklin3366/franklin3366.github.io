"use strict";

const mapCard = document.querySelector("#map");
const stage = document.querySelector("#map-stage");
const canvas = document.querySelector("#atlas");
const viewButtons = [...mapCard.querySelectorAll("[data-view]")];
const borderButtons = [...mapCard.querySelectorAll("[data-border-layer]")];
const chinaShortcut = document.querySelector("#focus-china");
const rotation = document.querySelector("#map-rotation");
const spinButton = document.querySelector("#map-spin");
const zoomIn = document.querySelector("#zoom-in");
const zoomOut = document.querySelector("#zoom-out");
const reset = document.querySelector("#reset");
const centerLabel = document.querySelector("#map-center");
const instructions = document.querySelector("#map-instructions");
const picker = document.querySelector("#map-places");
const detail = document.querySelector("#map-detail");
const detailContext = document.querySelector("#detail-context");
const detailName = document.querySelector("#detail-name");
const detailCountry = document.querySelector("#detail-country");
const detailRegion = document.querySelector("#detail-region");
const detailDistance = document.querySelector("#detail-distance");
const detailDate = document.querySelector("#detail-date");
const detailNote = document.querySelector("#detail-note");
const announcement = document.querySelector("#map-announcement");
const placeList = document.querySelector("#place-list");
const recordFilters = document.querySelector("#record-filters");
const countryFilter = document.querySelector("#country-filter");
const provinceFilter = document.querySelector("#province-filter");
const provinceFilterWrap = document.querySelector("#province-filter-wrap");
const search = document.querySelector("#search");
const recordsStatus = document.querySelector("#records-status");
const pages = document.querySelector("#records-pages");
const pageRange = document.querySelector("#records-range");
const previousPage = document.querySelector("#previous-page");
const nextPage = document.querySelector("#next-page");

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const initialCenter = [63, 24];
const chinaCenter = [105, 35.5];
const usCenter = [-97, 39];
const globeMaxZoom = 5;
const flatMaxZoom = 12;
const chinaNames = new Set(["中国", "中國", "中华人民共和国", "中華人民共和國", "中国大陆", "中國大陸", "china", "chn", "cn"]);
const earthRadiusKm = 6371.0088;
const spinDegreesPerSecond = 2;
const pageSize = 24;
const kilometers = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
const globeView = { center: [...initialCenter], zoom: 1 };
const flatView = { zoom: 1, offset: [0, 0] };
const borderVisibility = { country: true, province: true, prefecture: true };

let map;
let mode = "globe";
let running = !reducedMotion.matches;
let pinned = false;
let drag;
let flight;
let frame = 0;
let dirty = true;
let lastTime = null;
let lastPaint = -Infinity;
let lastReadout = -Infinity;
let entries = [];
let matches = [];
let recordPages = [];
let countryCounts = new Map();
let provinceCounts = new Map();
let annotations = new Map();
let recordsLoaded = false;
let active = null;
let invalidRecords = 0;
let page = 0;
let followActive = true;

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

function normalizeText(value) {
  return value.normalize("NFKC").trim().toLocaleLowerCase();
}

function annotationKey({ name, country, location }) {
  return JSON.stringify([country, name, ...location]);
}

function recordProvince({ place }) {
  return place.province || place.region || "其他地点";
}

function orient(lon, lat) {
  globeView.center = [((lon + 180) % 360 + 360) % 360 - 180, clamp(lat, -90, 90)];
}

function toggleControls() {
  const round = mode === "globe";
  const zoom = round ? globeView.zoom : flatView.zoom;
  mapCard.dataset.mode = mode;
  for (const button of viewButtons) {
    button.disabled = !map;
    button.setAttribute("aria-pressed", String(button.dataset.view === mode));
  }
  for (const button of borderButtons) {
    const { borderLayer } = button.dataset;
    button.disabled = !map || (borderLayer !== "country" && !map.provinceAreas.length);
    button.setAttribute("aria-checked", String(borderVisibility[borderLayer]));
  }
  chinaShortcut.disabled = !countryCounts.has("中国");
  chinaShortcut.setAttribute("aria-pressed", String(countryFilter.value === "中国"));
  rotation.hidden = !round || !map;
  centerLabel.hidden = !round || !map;
  detailDistance.hidden = !round || !map || !active;
  zoomIn.disabled = !map || zoom >= (round ? globeMaxZoom : flatMaxZoom);
  zoomOut.disabled = !map || zoom <= 1;
  reset.disabled = !map || (!round && zoom === 1);
  stage.classList.toggle("is-zoomed", zoom > 1);
  stage.setAttribute("aria-label", round ? "可拖动旋转的旅行地球" : "可缩放的平面世界地图");
  setText(instructions, round
    ? "用方向键旋转，按加号或减号缩放，按 0 恢复全景。也可从到访地点菜单中选择位置。"
    : "按加号或减号缩放，放大后可拖动地图或用方向键移动。按 0 恢复全景。");
  setText(spinButton, running ? "暂停自转" : "继续自转");
  const unvisitedProvince = countryFilter.value === "中国" && provinceFilter.value && !provinceCounts.get(provinceFilter.value);
  const context = unvisitedProvince ? "未到访省级行政区" : !round || !map ? "当前旅行记录"
    : flight ? "正在定位的旅行记录"
    : pinned ? "已定位的旅行记录"
    : "距视野中心最近的到访地点";
  setText(detailContext, context);
}

function showPage(keepPosition = false) {
  const total = matches.length;
  page = clamp(page, 0, Math.max(0, recordPages.length - 1));
  const visible = recordPages[page] ?? [];
  const start = visible.length ? matches.indexOf(visible[0]) : 0;
  const end = start + visible.length;
  const viewport = document.scrollingElement;
  if (keepPosition && viewport) {
    // Prevent a shorter page from clamping the visitor's scroll position.
    const spareHeight = Math.max(0, viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop);
    const minimumHeight = Math.max(0, Math.ceil(placeList.getBoundingClientRect().height - spareHeight));
    placeList.style.minBlockSize = minimumHeight + "px";
  } else placeList.style.minBlockSize = "";
  const rows = document.createDocumentFragment();
  const byProvince = countryFilter.value === "中国";
  const provinceCountsOnPage = new Map();
  if (byProvince) {
    for (const entry of visible) {
      const province = recordProvince(entry);
      provinceCountsOnPage.set(province, (provinceCountsOnPage.get(province) ?? 0) + 1);
    }
  }
  let region = "";
  for (const entry of visible) {
    const nextRegion = recordProvince(entry);
    if (byProvince && region !== nextRegion) {
      region = nextRegion;
      const heading = document.createElement("li");
      const title = document.createElement("h3");
      const count = document.createElement("small");
      heading.className = "record-province";
      title.textContent = region;
      count.textContent = provinceCountsOnPage.get(region) + " 条";
      heading.append(title, count);
      rows.append(heading);
    }
    rows.append(entry.row);
  }
  placeList.replaceChildren(rows);
  pages.hidden = recordPages.length <= 1;
  pageRange.textContent = total ? (start + 1) + "–" + end + " / " + total : "";
  previousPage.disabled = start === 0;
  nextPage.disabled = end >= total;
}

function paginateRecords() {
  const total = matches.length;
  const pageCount = Math.ceil(total / pageSize);
  return Array.from({ length: pageCount }, (_, index) => matches.slice(
    Math.floor(index * total / pageCount), Math.floor((index + 1) * total / pageCount),
  ));
}

function filterPlaces() {
  const country = countryFilter.value;
  const province = country === "中国" ? provinceFilter.value : "";
  const query = normalizeText(search.value);
  provinceFilterWrap.hidden = country !== "中国" || !provinceCounts.size;
  matches = entries.filter((entry) => {
    const { place } = entry;
    return (!country || place.filterCountry === country) && (!province || recordProvince(entry) === province)
      && entry.searchable.includes(query);
  });
  if (country === "中国") {
    matches.sort((a, b) => (provinceCounts.get(recordProvince(b)) ?? 0) - (provinceCounts.get(recordProvince(a)) ?? 0)
      || recordProvince(a).localeCompare(recordProvince(b), "zh-CN"));
  }
  recordPages = paginateRecords();
  page = 0;
  showPage();
  picker.replaceChildren(...matches.map(({ label, key }) => new Option(label, key)));
  picker.closest("label").hidden = !matches.length;
  if (!matches.includes(active)) {
    flight = null;
    pinned = false;
    if (matches.length) {
      if (map) showNearest();
      else showPlace(matches[0], followActive);
    } else showEmptyDetail(province);
  } else picker.value = active.key;
  const messages = [];
  if (invalidRecords) messages.push("有 " + invalidRecords + " 条记录的格式需要更正。");
  if (!entries.length && !invalidRecords) messages.push("还没有旅行记录。");
  if (province && !provinceCounts.get(province)) messages.push(province + "暂无到访记录。");
  else if (entries.length && !matches.length) messages.push("没有找到符合条件的地点。");
  if (matches.length) {
    const label = province || country;
    let summary = (label ? label + " · " : "") + matches.length + " 条记录";
    if (country === "中国" && !province && !query && provinceCounts.size) {
      const visited = [...provinceCounts.values()].filter(Boolean).length;
      summary += " · 已到访 " + visited + " 个省级行政区 · 未到访 " + (provinceCounts.size - visited) + " 个";
    }
    messages.push(summary);
  }
  recordsStatus.textContent = messages.join(" ");
  recordsStatus.classList.toggle("has-matches", Boolean(matches.length) && !invalidRecords);
  toggleControls();
  redraw();
}

function revealRecord(entry) {
  const position = recordPages.findIndex((items) => items.includes(entry));
  if (position < 0 || page === position) return;
  page = position;
  showPage(true);
}

function showEmptyDetail(province) {
  active?.card.setAttribute("aria-pressed", "false");
  active = null;
  detail.hidden = !province;
  if (!province) return;
  detailName.textContent = province;
  detailCountry.textContent = "中国";
  detailCountry.hidden = false;
  detailRegion.hidden = true;
  detailDate.hidden = true;
  detailNote.textContent = provinceCounts.get(province) ? "没有找到符合条件的地点。" : "暂无到访记录。";
  detail.querySelector(".photo-gallery")?.remove();
}

function showPlace(entry, reveal = false) {
  if (entry !== active) {
    active?.card.setAttribute("aria-pressed", "false");
    active = entry;
    const { place, card, key } = entry;
    picker.value = key;
    card.setAttribute("aria-pressed", "true");
    detail.hidden = false;
    detailCountry.textContent = place.country;
    detailCountry.hidden = place.country === place.name;
    const qualifier = place.name.match(/（[^（）]+）$/u);
    if (qualifier) {
      const suffix = document.createElement("span");
      suffix.className = "detail-qualifier";
      suffix.textContent = qualifier[0];
      detailName.replaceChildren(place.name.slice(0, qualifier.index), document.createElement("wbr"), suffix);
    } else detailName.textContent = place.name;
    detailDate.hidden = !place.visited;
    detailDate.textContent = place.visited ? "到访时间 " + place.visited : "";
    detailNote.textContent = place.note || "暂无旅行笔记。";
    detail.querySelector(".photo-gallery")?.remove();
    appendGallery(detail, place.images, place.name);
    lastReadout = -Infinity;
  }
  const metadata = [entry.place.province || entry.place.region, entry.place.kind].filter(Boolean).join(" · ");
  detailRegion.hidden = !metadata;
  setText(detailRegion, metadata);
  detailDistance.hidden = mode !== "globe" || !map;
  if (reveal) revealRecord(entry);
}

function showNearest() {
  if (!matches.length) return;
  let closest = matches.includes(active) ? active : matches[0];
  let nearestDistance = d3.geoDistance(globeView.center, closest.place.location);
  for (const entry of matches) {
    const distance = d3.geoDistance(globeView.center, entry.place.location);
    if (distance < nearestDistance - 1e-10) {
      closest = entry;
      nearestDistance = distance;
    }
  }
  showPlace(closest, followActive && !search.value && !placeList.contains(document.activeElement));
}

function coordinateText(value, positive, negative) {
  return Math.abs(value).toFixed(1) + "°" + (value < 0 ? negative : positive);
}

function updateReadout(now, force) {
  if (mode !== "globe" || (!force && now - lastReadout < 125)) return;
  lastReadout = now;
  const [lon, lat] = globeView.center;
  setText(centerLabel, "视野中心 " + coordinateText(lat, "N", "S") + " · " + coordinateText(lon, "E", "W"));
  if (!active) return;
  const distance = d3.geoDistance(globeView.center, active.place.location) * earthRadiusKm;
  const value = distance < 1 ? Math.round(distance * 1000) + " 米" : kilometers.format(distance) + " 公里";
  setText(detailDistance, distance < 0.001 ? "位于视野中心" : "距中心约 " + value);
}

function spinning() {
  const focus = document.activeElement;
  return mode === "globe" && running && !drag && !flight && focus !== picker && !detail.contains(focus);
}

function schedule() {
  if (map && !frame && !document.hidden) frame = requestAnimationFrame(animate);
}

function redraw() {
  dirty = true;
  schedule();
}

function animate(now) {
  frame = 0;
  const elapsed = lastTime === null ? 0 : Math.max(0, now - lastTime);
  lastTime = now;
  if (flight) {
    const progress = clamp((now - flight.start) / flight.duration, 0, 1);
    const eased = progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2;
    globeView.center = progress === 1 ? [...flight.destination] : flight.route(eased);
    if (progress === 1) {
      flight = null;
      dirty = true;
      toggleControls();
    }
  } else if (spinning()) {
    orient(globeView.center[0] + elapsed * spinDegreesPerSecond / 1000, globeView.center[1]);
  }
  if (dirty || now - lastPaint >= 32) {
    const forced = dirty;
    dirty = false;
    lastPaint = now;
    if (mode === "globe" && !pinned && !flight) showNearest();
    map.draw(mode, globeView, flatView, matches, active, borderVisibility);
    updateReadout(now, forced);
  }
  if (flight || spinning()) schedule();
  else lastTime = null;
}

function normalizePlace(record) {
  if (!record || typeof record !== "object") return null;
  const { name, country, lat, lng, visited = "", note = "" } = record;
  if (typeof name !== "string" || !name.trim() || typeof country !== "string" || !country.trim()) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (typeof visited !== "string" || typeof note !== "string") return null;
  const date = visited.trim();
  if (date && !/^\d{4}-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?$/.test(date)) return null;
  if (date.length === 10) {
    const parsed = new Date(date + "T00:00:00Z");
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
  }
  const countryName = country.trim();
  return {
    name: name.trim(), country: countryName, location: [lng, lat],
    filterCountry: chinaNames.has(normalizeText(countryName)) ? "中国" : countryName,
    visited: date, note: note.trim(), images: record.images,
  };
}

function makeEntry(place, index) {
  const key = String(index);
  const row = document.createElement("li");
  const card = document.createElement("button");
  card.className = "record";
  card.type = "button";
  card.setAttribute("aria-pressed", "false");
  const name = document.createElement("span");
  name.className = "record-name";
  name.textContent = place.name;
  const meta = document.createElement("span");
  meta.className = "record-meta";
  card.append(name, meta);
  row.append(card);
  const entry = { place, key, row, card, meta };
  card.addEventListener("click", () => locate(entry, true));
  return entry;
}

function updateProvinceOptions() {
  const selected = provinceFilter.value;
  const visited = document.createElement("optgroup");
  const unvisited = document.createElement("optgroup");
  const sorted = [...provinceCounts].sort(([a, n], [b, m]) => m - n || a.localeCompare(b, "zh-CN"));
  for (const [province, count] of sorted) {
    (count ? visited : unvisited).append(new Option(province + " · " + (count || "未到访"), province));
  }
  visited.label = "已到访 · " + visited.children.length;
  unvisited.label = "未到访 · " + unvisited.children.length;
  provinceFilter.replaceChildren(new Option("全部省级行政区", ""), ...[visited, unvisited].filter(({ children }) => children.length));
  provinceFilter.value = provinceCounts.has(selected) ? selected : "";
}

function syncPlaceMetadata() {
  provinceCounts = new Map(map?.provinceAreas.map(({ name }) => [name, 0]) ?? []);
  for (const entry of entries) {
    const { place, meta } = entry;
    const extra = annotations.get(annotationKey(place));
    place.region = extra?.region ?? "";
    place.kind = extra?.kind ?? "";
    place.province = map?.provinceFor(place) ?? "";
    const region = place.province || place.region;
    entry.label = [...new Set([place.name, region, place.country].filter(Boolean))].join(" · ");
    meta.textContent = [...new Set([region, place.country, place.visited].filter(Boolean))].join(" · ");
    entry.searchable = normalizeText([place.name, place.country, place.filterCountry, region, ...(extra?.aliases ?? [])].join(" "));
    if (place.province) provinceCounts.set(place.province, provinceCounts.get(place.province) + 1);
  }
  updateProvinceOptions();
  map?.setPlaces(entries.map(({ place }) => place));
}

async function readJson(path) {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) throw new Error("Could not load " + path + " (" + response.status + ")");
  return response.json();
}

async function loadPlaces() {
  try {
    const data = await readJson("./data/places.json");
    if (!Array.isArray(data)) throw new Error("Travel records must be an array");
    const places = data.map(normalizePlace).filter(Boolean);
    invalidRecords = data.length - places.length;
    places.sort((a, b) => b.visited.localeCompare(a.visited) || a.name.localeCompare(b.name, "zh-CN"));
    const uniquePlaces = new Set(places.map(({ name, country }) => JSON.stringify([name, country])));
    document.querySelector("#place-count").textContent = uniquePlaces.size;
    countryCounts = new Map();
    for (const { filterCountry } of places) countryCounts.set(filterCountry, (countryCounts.get(filterCountry) ?? 0) + 1);
    document.querySelector("#country-count").textContent = countryCounts.size;
    const options = [...countryCounts].sort(([a, n], [b, m]) => m - n || a.localeCompare(b, "zh-CN"));
    countryFilter.replaceChildren(new Option("全部 · " + places.length, ""), ...options.map(([country, count]) => new Option(country + " · " + count, country)));
    recordFilters.hidden = !places.length;
    entries = places.map(makeEntry);
    recordsLoaded = true;
    syncPlaceMetadata();
    filterPlaces();
  } catch (error) {
    recordsStatus.textContent = "暂时无法读取旅行记录。";
    console.error(error);
  }
}

async function loadMap() {
  try {
    const [land, geography, administration] = await Promise.all([
      readJson("./assets/land.json"),
      readJson("./assets/travel-boundaries.json"),
      readJson("./assets/travel-administration.json").catch((error) => {
        console.warn("Regional boundaries could not be loaded", error);
        return null;
      }),
    ]);
    map = createTravelMap(stage, canvas, land, geography, administration);
    annotations = new Map((administration?.annotations ?? []).map((record) => [annotationKey(record), record]));
    if (recordsLoaded) {
      syncPlaceMetadata();
      if (countryFilter.value) focusScope();
      filterPlaces();
      if (!pinned) showNearest();
    }
    new ResizeObserver(redraw).observe(stage);
    toggleControls();
    redraw();
  } catch (error) {
    document.querySelector("#map-error").hidden = false;
    console.error(error);
  }
}

function focusScope() {
  const country = countryFilter.value;
  const area = country === "中国" && map.provinceByName.get(provinceFilter.value);
  if (area) {
    const [west, south, east, north] = area.bounds;
    const span = Math.max((east - west) * Math.cos(area.center[1] * Math.PI / 180), north - south, 0.01);
    globeView.center = [...area.center];
    globeView.zoom = clamp(74 / span, 3, globeMaxZoom);
    flatView.zoom = clamp(170 / span, 5, flatMaxZoom);
  } else {
    if (country === "中国") globeView.center = [...chinaCenter];
    else if (country === "美国") globeView.center = [...usCenter];
    else if (country) {
      const points = entries.filter(({ place }) => place.filterCountry === country).map(({ place }) => place.location);
      const center = d3.geoCentroid({ type: "MultiPoint", coordinates: points });
      globeView.center = center.every(Number.isFinite) ? center : [...points[0]];
    } else globeView.center = [...initialCenter];
    globeView.zoom = country ? 2.23 : 1;
    flatView.zoom = country === "中国" ? 3.65 : country ? 3.25 : 1;
  }
  flatView.offset = country ? map.flatOffsetFor(globeView.center) : [0, 0];
}

function changeScope(country, province = "") {
  countryFilter.value = country;
  provinceFilter.value = province;
  running = !country && !reducedMotion.matches;
  pinned = false;
  flight = null;
  lastTime = null;
  followActive = !search.value.trim();
  if (map) focusScope();
  filterPlaces();
  if (map) showNearest();
}

function focusFlat(location) {
  flatView.zoom = Math.max(flatView.zoom, 2);
  flatView.offset = map.flatOffsetFor(location);
}

function locate(entry, fromRecords = false) {
  if (!entry || !matches.includes(entry)) return;
  const { place } = entry;
  pinned = true;
  running = false;
  flight = null;
  lastTime = null;
  followActive = true;
  showPlace(entry, true);
  if (map && mode === "globe") {
    const distance = d3.geoDistance(globeView.center, place.location);
    if (reducedMotion.matches || distance < 0.004) globeView.center = [...place.location];
    else {
      flight = {
        start: performance.now(),
        duration: 420 + Math.min(1, distance / Math.PI) * 600,
        route: d3.geoInterpolate(globeView.center, place.location),
        destination: place.location,
      };
    }
  } else {
    globeView.center = [...place.location];
    if (map) focusFlat(place.location);
  }
  announcement.textContent = "已选择 " + entry.label;
  toggleControls();
  redraw();
  if (map && fromRecords) {
    stage.focus({ preventScroll: true });
    stage.scrollIntoView({ block: "nearest", behavior: reducedMotion.matches ? "instant" : "smooth" });
  }
}

function switchView(next) {
  if (!map || next === mode) return;
  if (flight) globeView.center = [...flight.destination];
  flight = null;
  drag = null;
  lastTime = null;
  mode = next;
  stage.classList.remove("is-dragging");
  setHover(null);
  if (mode === "flat" && pinned && flatView.zoom > 1 && active) focusFlat(active.place.location);
  toggleControls();
  redraw();
}

function zoomBy(factor) {
  const round = mode === "globe";
  const view = round ? globeView : flatView;
  view.zoom = clamp(view.zoom * factor, 1, round ? globeMaxZoom : flatMaxZoom);
  toggleControls();
  redraw();
}

function resetMap() {
  flight = null;
  lastTime = null;
  if (mode === "globe") {
    globeView.center = [...initialCenter];
    globeView.zoom = 1;
    pinned = false;
  } else {
    flatView.zoom = 1;
    flatView.offset = [0, 0];
  }
  toggleControls();
  redraw();
}

function turnGlobe(lon, lat) {
  flight = null;
  pinned = false;
  lastTime = null;
  orient(globeView.center[0] + lon, globeView.center[1] + lat);
  toggleControls();
  redraw();
}

function browsePage(direction) {
  followActive = false;
  page += direction;
  showPage(true);
}

for (const button of viewButtons) button.addEventListener("click", () => switchView(button.dataset.view));
for (const button of borderButtons) {
  button.addEventListener("click", () => {
    const { borderLayer } = button.dataset;
    borderVisibility[borderLayer] = !borderVisibility[borderLayer];
    toggleControls();
    redraw();
  });
}
for (const button of rotation.querySelectorAll("[data-turn]")) {
  button.addEventListener("click", () => turnGlobe(Number(button.dataset.turn), 0));
}

spinButton.addEventListener("click", () => {
  running = !running;
  pinned = false;
  flight = null;
  lastTime = null;
  toggleControls();
  redraw();
});
zoomIn.addEventListener("click", () => zoomBy(1.4));
zoomOut.addEventListener("click", () => zoomBy(1 / 1.4));
reset.addEventListener("click", resetMap);
picker.addEventListener("change", () => locate(entries[Number(picker.value)]));
picker.addEventListener("focus", () => { lastTime = null; });
picker.addEventListener("blur", redraw);
detail.addEventListener("focusout", redraw);
countryFilter.addEventListener("change", () => changeScope(countryFilter.value));
provinceFilter.addEventListener("change", () => changeScope("中国", provinceFilter.value));
chinaShortcut.addEventListener("click", () => {
  search.value = "";
  changeScope("中国");
});
search.addEventListener("input", () => {
  followActive = !search.value.trim();
  filterPlaces();
  if (followActive && active) revealRecord(active);
});
previousPage.addEventListener("click", () => browsePage(-1));
nextPage.addEventListener("click", () => browsePage(1));

stage.addEventListener("keydown", (event) => {
  if (!map || event.target !== stage || event.ctrlKey || event.metaKey || event.altKey) return;
  const shifts = {
    ArrowLeft: [-15, 0], ArrowRight: [15, 0], ArrowUp: [0, 12], ArrowDown: [0, -12],
  };
  if (event.key === "+" || event.key === "=") zoomBy(1.4);
  else if (event.key === "-") zoomBy(1 / 1.4);
  else if (event.key === "0") resetMap();
  else if (Object.hasOwn(shifts, event.key)) {
    const [x, y] = shifts[event.key];
    if (mode === "globe") turnGlobe(x, y);
    else if (flatView.zoom > 1) {
      flatView.offset[0] -= x * 3 / map.flatScale;
      flatView.offset[1] += y * 3 / map.flatScale;
      redraw();
    } else return;
  } else return;
  event.preventDefault();
});

function setHover(entry) {
  const label = entry?.label ?? "";
  if (canvas.title !== label) canvas.title = label;
  canvas.classList.toggle("is-point", Boolean(entry));
}

canvas.addEventListener("pointerdown", (event) => {
  if (!map || drag || event.button !== 0) return;
  if (flight) {
    flight = null;
    pinned = false;
    toggleControls();
    redraw();
  }
  lastTime = null;
  drag = {
    id: event.pointerId, x: event.clientX, y: event.clientY, moved: false,
    center: [...globeView.center], offset: [...flatView.offset],
  };
  canvas.setPointerCapture(event.pointerId);
});

canvas.addEventListener("pointermove", (event) => {
  if (!map) return;
  if (!drag) {
    if (event.pointerType === "mouse") setHover(map.hitTest(event.clientX, event.clientY, 11));
    return;
  }
  if (drag.id !== event.pointerId || (mode === "flat" && flatView.zoom === 1)) return;
  const dx = event.clientX - drag.x;
  const dy = event.clientY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 5) return;
  if (!drag.moved) {
    drag.moved = true;
    if (mode === "globe") pinned = false;
    stage.classList.add("is-dragging");
    setHover(null);
    toggleControls();
  }
  if (mode === "globe") {
    orient(drag.center[0] - dx * 65 / map.globeRadius, drag.center[1] + dy * 65 / map.globeRadius);
  } else {
    flatView.offset = [drag.offset[0] + dx / map.flatScale, drag.offset[1] + dy / map.flatScale];
  }
  redraw();
});
canvas.addEventListener("pointerleave", () => setHover(null));

function endDrag(event, pick) {
  if (drag?.id !== event.pointerId) return;
  const moved = drag.moved;
  drag = null;
  lastTime = null;
  stage.classList.remove("is-dragging");
  if (!moved && pick) {
    const entry = map.hitTest(event.clientX, event.clientY, event.pointerType === "touch" ? 22 : 11);
    if (entry) {
      locate(entry);
      return;
    }
  }
  redraw();
}

canvas.addEventListener("pointerup", (event) => endDrag(event, true));
canvas.addEventListener("pointercancel", (event) => endDrag(event, false));
canvas.addEventListener("lostpointercapture", (event) => endDrag(event, false));

reducedMotion.addEventListener("change", () => {
  if (reducedMotion.matches) {
    running = false;
    if (flight) globeView.center = [...flight.destination];
    flight = null;
    lastTime = null;
    toggleControls();
    redraw();
  }
});
document.addEventListener("visibilitychange", () => {
  lastTime = null;
  if (document.hidden) {
    cancelAnimationFrame(frame);
    frame = 0;
  } else redraw();
});

loadMap();
loadPlaces();
