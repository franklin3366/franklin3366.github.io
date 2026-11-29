"use strict";

const mapCard = document.querySelector("#map");
const stage = document.querySelector("#map-stage");
const canvas = document.querySelector("#atlas");
const viewButtons = [...mapCard.querySelectorAll("[data-view]")];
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
const detailDistance = document.querySelector("#detail-distance");
const detailDate = document.querySelector("#detail-date");
const detailNote = document.querySelector("#detail-note");
const announcement = document.querySelector("#map-announcement");
const placeList = document.querySelector("#place-list");
const search = document.querySelector("#search");
const recordsStatus = document.querySelector("#records-status");
const pages = document.querySelector("#records-pages");
const pageRange = document.querySelector("#records-range");
const previousPage = document.querySelector("#previous-page");
const nextPage = document.querySelector("#next-page");

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const initialCenter = [63, 24];
const earthRadiusKm = 6371.0088;
const spinDegreesPerSecond = 2;
const pageSize = 6;
const kilometers = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
const globeView = { center: [...initialCenter], zoom: 1 };
const flatView = { zoom: 1, offset: [0, 0] };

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
let active = null;
let invalidRecords = 0;
let page = 0;
let followActive = true;

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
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
  rotation.hidden = !round || !map;
  centerLabel.hidden = !round || !map;
  detailDistance.hidden = !round || !map;
  zoomIn.disabled = !map || zoom >= (round ? 2 : 7);
  zoomOut.disabled = !map || zoom <= 1;
  reset.disabled = !map || (!round && zoom === 1);
  stage.classList.toggle("is-zoomed", zoom > 1);
  stage.setAttribute("aria-label", round ? "可拖动旋转的旅行地球" : "可缩放的平面世界地图");
  setText(instructions, round
    ? "用方向键旋转，按加号或减号缩放，按 0 恢复全景。也可从到访地点菜单中选择位置。"
    : "按加号或减号缩放，放大后可拖动地图或用方向键移动。按 0 恢复全景。");
  setText(spinButton, running ? "暂停自转" : "继续自转");
  const context = !round || !map ? "当前旅行记录"
    : flight ? "正在定位的旅行记录"
    : pinned ? "已定位的旅行记录"
    : "距视野中心最近的到访地点";
  setText(detailContext, context);
}

function showPage() {
  const total = matches.length;
  page = clamp(page, 0, Math.max(0, Math.ceil(total / pageSize) - 1));
  const start = page * pageSize;
  const end = Math.min(start + pageSize, total);
  const visible = new Set(matches.slice(start, end));
  for (const entry of entries) entry.row.hidden = !visible.has(entry);
  pages.hidden = total <= pageSize;
  pageRange.textContent = (start + 1) + "–" + end + " / " + total;
  previousPage.disabled = start === 0;
  nextPage.disabled = end >= total;
}

function filterPlaces() {
  const query = search.value.trim().toLocaleLowerCase();
  matches = entries.filter(({ place }) => (place.name + " " + place.country).toLocaleLowerCase().includes(query));
  page = 0;
  showPage();
  const messages = [];
  if (invalidRecords) messages.push("有 " + invalidRecords + " 条记录的格式需要更正。");
  if (!entries.length && !invalidRecords) messages.push("还没有旅行记录。");
  if (entries.length && !matches.length) messages.push("没有找到符合条件的地点。");
  recordsStatus.textContent = messages.join(" ");
  recordsStatus.hidden = !messages.length;
  redraw();
}

function revealRecord(entry) {
  const position = matches.indexOf(entry);
  if (position < 0 || page === Math.floor(position / pageSize)) return;
  page = Math.floor(position / pageSize);
  showPage();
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
  if (reveal) revealRecord(entry);
}

function showNearest() {
  if (!entries.length) return;
  let closest = active ?? entries[0];
  let nearestDistance = d3.geoDistance(globeView.center, closest.place.location);
  for (const entry of entries) {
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
    map.draw(mode, globeView, flatView, matches, active);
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
  return {
    name: name.trim(), country: country.trim(), location: [lng, lat],
    visited: date, note: note.trim(), images: record.images,
  };
}

function makeEntry(place, index) {
  const key = String(index);
  const label = place.name === place.country ? place.name : place.name + " · " + place.country;
  picker.add(new Option(label, key));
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
  meta.textContent = [place.country, place.visited].filter(Boolean).join(" · ");
  card.append(name, meta);
  row.append(card);
  placeList.append(row);
  const entry = { place, key, label, row, card };
  card.addEventListener("click", () => locate(entry, true));
  return entry;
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
    document.querySelector("#country-count").textContent = new Set(places.map(({ country }) => country)).size;
    document.querySelector("#search-wrap").hidden = !places.length;
    document.querySelector("#map-picker").hidden = !places.length;
    entries = places.map(makeEntry);
    filterPlaces();
    if (map) {
      map.setPlaces(places);
      showNearest();
    } else if (entries.length) showPlace(entries[0], true);
  } catch (error) {
    recordsStatus.textContent = "暂时无法读取旅行记录。";
    console.error(error);
  }
}

async function loadMap() {
  try {
    const [land, geography] = await Promise.all([
      readJson("./assets/land.json"),
      readJson("./assets/travel-boundaries.json"),
    ]);
    map = createTravelMap(stage, canvas, land, geography);
    map.setPlaces(entries.map(({ place }) => place));
    new ResizeObserver(redraw).observe(stage);
    toggleControls();
    redraw();
  } catch (error) {
    document.querySelector("#map-error").hidden = false;
    console.error(error);
  }
}

function focusFlat(location) {
  flatView.zoom = Math.max(flatView.zoom, 2);
  flatView.offset = map.flatOffsetFor(location);
}

function locate(entry, fromRecords = false) {
  if (!entry) return;
  const { place } = entry;
  if (!matches.includes(entry)) {
    search.value = "";
    filterPlaces();
  }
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
  view.zoom = clamp(view.zoom * factor, 1, round ? 2 : 7);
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
  showPage();
}

for (const button of viewButtons) button.addEventListener("click", () => switchView(button.dataset.view));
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
