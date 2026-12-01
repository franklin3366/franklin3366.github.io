"use strict";

const worldOutline = { type: "Sphere" };
const continents = [
  ["北美洲", -105, 49], ["南美洲", -59, -15], ["欧洲", 16, 52],
  ["非洲", 19, 10], ["亚洲", 91, 49], ["大洋洲", 137, -26], ["南极洲", 0, -79],
];
const oceans = [["太平洋", -143, 6], ["大西洋", -38, 21], ["印度洋", 76, -26]];

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function createTravelMap(stage, canvas, landPolygons, geography, administration) {
  const geo = globalThis.d3;
  const ctx = canvas.getContext("2d");
  if (!ctx || !geo?.geoOrthographic || !geo.geoEqualEarth) throw new Error("Map rendering is unavailable");

  // D3 expects the exterior rings of small spherical polygons to run clockwise.
  function polygonShape(polygons) {
    return {
      type: "MultiPolygon",
      coordinates: polygons.map((coordinates) =>
        geo.geoArea({ type: "Polygon", coordinates }) > 2 * Math.PI
          ? coordinates.map((ring) => [...ring].reverse())
          : coordinates
      ),
    };
  }

  const land = polygonShape(landPolygons);
  const regions = geography.regions.map(({ names, polygons }) => ({
    names,
    shape: polygonShape(polygons),
  }));
  const borders = { type: "MultiLineString", coordinates: geography.borders };
  const disputed = { type: "MultiLineString", coordinates: geography.disputed };
  const grid = geo.geoGraticule().step([30, 30])();
  const globe = geo.geoOrthographic().clipAngle(90).precision(0.48);
  const flat = geo.geoEqualEarth().precision(0.35);
  const flatUnit = geo.geoEqualEarth().scale(1).translate([0, 0]).precision(0.0005);
  const unitPath = geo.geoPath(flatUnit);
  const styles = getComputedStyle(stage);
  const mapColor = (name) => styles.getPropertyValue("--map-" + name).trim();
  const colors = {
    land: mapColor("land"), visited: mapColor("visited"), coast: mapColor("coast"),
    border: mapColor("border"), disputed: mapColor("disputed"), pin: mapColor("pin"),
    province: mapColor("province"), prefecture: mapColor("prefecture"),
  };
  const widths = Object.fromEntries(["country", "province", "prefecture"].map((layer) => [layer, parseFloat(mapColor("width-" + layer))]));
  const normalized = (name) => name.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  const byName = new Map();
  for (const region of regions) {
    for (const name of new Set(region.names.map(normalized))) {
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(region);
    }
  }

  const provinceAreas = (administration?.china.areas ?? []).map(({ name, code, center, bounds, polygons }) => ({
    name, code, center, bounds, shape: polygonShape(polygons),
  }));
  const provinceByName = new Map(provinceAreas.map((area) => [area.name, area]));
  const chinaMask = {
    type: "MultiPolygon",
    coordinates: [
      ...(byName.get("chn")?.[0]?.shape.coordinates ?? []),
      ...provinceAreas.filter(({ code }) => ["710000", "810000", "820000"].includes(code)).flatMap(({ shape }) => shape.coordinates),
    ],
  };

  function boundaryMesh(coordinates) {
    const geometry = { type: "MultiLineString", coordinates };
    const center = geo.geoCentroid(geometry);
    let angle = 0;
    for (const line of coordinates) {
      for (const position of line) angle = Math.max(angle, geo.geoDistance(center, position));
    }
    return { geometry, center, angle, bounds: unitPath.bounds(geometry) };
  }

  function unpackLines(lines, scale) {
    return lines.map((deltas) => {
      const line = [];
      let longitude = 0;
      let latitude = 0;
      for (let index = 0; index < deltas.length; index += 2) {
        longitude += deltas[index];
        latitude += deltas[index + 1];
        line.push([longitude / scale, latitude / scale]);
      }
      return line;
    });
  }

  const provinceLayers = [];
  const prefectureLayers = [];
  let chinaProvinces;
  if (administration) {
    const { china, usa } = administration;
    chinaProvinces = boundaryMesh(china.province);
    provinceLayers.push(chinaProvinces, boundaryMesh(unpackLines(usa.states, usa.scale)));
    prefectureLayers.push(boundaryMesh(china.city));
    for (const lines of Object.values(usa.counties)) prefectureLayers.push(boundaryMesh(unpackLines(lines, usa.scale)));
  }

  function meshInView(mesh, projection, center, width, height) {
    const scale = projection.scale();
    if (center) {
      if (geo.geoDistance(center, mesh.center) > Math.PI / 2 + mesh.angle) return false;
      const [x, y] = projection(mesh.center);
      const margin = scale * mesh.angle + 6;
      return x >= -margin && x <= width + margin && y >= -margin && y <= height + margin;
    }
    const [[left, top], [right, bottom]] = mesh.bounds;
    const [x, y] = projection.translate();
    return x + right * scale >= -6 && x + left * scale <= width + 6
      && y + bottom * scale >= -6 && y + top * scale <= height + 6;
  }

  function provinceFor(place) {
    if (place.filterCountry !== "中国") return "";
    if (provinceByName.has(place.region)) return place.region;
    return provinceAreas.find(({ shape }) => geo.geoContains(shape, place.location))?.name ?? "";
  }

  let visited = polygonShape([]);
  let visitedProvinces = polygonShape([]);
  let pins = [];
  let radius = 1;
  let flatBase;

  function setPlaces(places) {
    const matched = new Set();
    const provinceMatches = new Set();
    for (const { country, filterCountry, location, province } of places) {
      if (filterCountry === "中国" && provinceAreas.length) {
        if (provinceByName.has(province)) provinceMatches.add(provinceByName.get(province));
        continue;
      }
      const named = byName.get(normalized(country));
      const candidates = named?.length === 1
        ? named
        : (named ?? regions).filter(({ shape }) => geo.geoContains(shape, location));
      if (candidates.length === 1) matched.add(candidates[0]);
    }
    visited = {
      type: "MultiPolygon",
      coordinates: [...matched].flatMap(({ shape }) => shape.coordinates),
    };
    visitedProvinces = {
      type: "MultiPolygon",
      coordinates: [...provinceMatches].flatMap(({ shape }) => shape.coordinates),
    };
  }

  function flatProjection(width, height, view) {
    if (flatBase?.width !== width || flatBase.height !== height) {
      const padding = Math.min(32, width * 0.046);
      flat.fitExtent([[padding, padding], [width - padding, height - padding]], worldOutline);
      const [minimum, maximum] = geo.geoPath(flat).bounds(worldOutline);
      flatBase = {
        width, height, scale: flat.scale(), origin: flat.translate(),
        half: minimum.map((value, axis) => (maximum[axis] - value) / 2),
      };
    }
    const scale = flatBase.scale * view.zoom;
    const offsets = [width, height].map((size, axis) => {
      const allowance = view.zoom > 1 ? 24 : 0;
      const limit = Math.max(0, flatBase.half[axis] * view.zoom - size / 2 + allowance);
      return clamp(view.offset[axis] * scale, -limit, limit);
    });
    view.offset = offsets.map((offset) => offset / scale);
    return flat.scale(scale).translate(offsets.map((offset, axis) => flatBase.origin[axis] + offset));
  }

  function disk(x, y, size, color) {
    ctx.beginPath();
    ctx.arc(x, y, size, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
  }

  function draw(mode, globeView, flatView, entries, active, visibility) {
    const { clientWidth: width, clientHeight: height } = stage;
    if (!width || !height) return;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const round = mode === "globe";
    const [x, y] = [width / 2, height / 2];
    const [lon, lat] = globeView.center;
    radius = Math.max(1, Math.min(x, y, 220) - 15) * globeView.zoom;
    const projection = round
      ? globe.scale(radius).translate([x, y]).rotate([-lon, -lat])
      : flatProjection(width, height, flatView);
    const path = geo.geoPath(projection, ctx);
    const inView = (mesh) => meshInView(mesh, projection, round ? globeView.center : null, width, height);
    const localDetail = round ? globeView.zoom >= 1.85 : flatView.zoom >= 2.65;
    const localView = localDetail && provinceLayers.some(inView);

    function shape(geometry, { fill, stroke, width: lineWidth, dash = [] }) {
      ctx.beginPath();
      path(geometry);
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
      }
      if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lineWidth;
        ctx.setLineDash(dash);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    if (round) {
      const sea = ctx.createRadialGradient(x - radius * 0.24, y - radius * 0.28, radius * 0.08, x, y, radius);
      sea.addColorStop(0, "#dfefec");
      sea.addColorStop(1, "#bdd7d4");
      ctx.save();
      ctx.shadowColor = "#244e4224";
      ctx.shadowBlur = 11;
      ctx.shadowOffsetY = 2;
      disk(x, y, radius, sea);
      ctx.restore();
    } else {
      shape(worldOutline, { fill: "#cfe4df", stroke: colors.coast, width: 0.85 });
    }

    ctx.save();
    ctx.beginPath();
    path(worldOutline);
    ctx.clip();
    shape(land, { fill: colors.land });
    shape(visited, { fill: colors.visited });
    if (visitedProvinces.coordinates.length) {
      ctx.save();
      ctx.beginPath();
      path(chinaMask);
      ctx.clip();
      shape(visitedProvinces, { fill: colors.visited });
      ctx.restore();
    }
    shape(land, { stroke: colors.coast, width: 0.62 });
    shape(grid, { stroke: "#91b2a6", width: 0.47 });
    if (visibility.prefecture && localDetail) {
      const layers = prefectureLayers.filter(inView);
      if (layers.length) {
        ctx.globalAlpha = 0.83;
        shape({ type: "GeometryCollection", geometries: layers.map(({ geometry }) => geometry) }, {
          stroke: colors.prefecture, width: widths.prefecture,
        });
        ctx.globalAlpha = 1;
      }
    }
    if (visibility.province) {
      for (const mesh of provinceLayers.filter(inView)) shape(mesh.geometry, { stroke: colors.province, width: widths.province });
    }
    if (visibility.country) {
      shape(borders, { stroke: colors.border, width: widths.country });
      shape(disputed, { stroke: colors.disputed, width: widths.country, dash: [3.5, 2.8] });
    }
    ctx.restore();

    if (!round && !localView) {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = (width < 500 ? "600 11px" : "600 13px") + " system-ui, sans-serif";
      ctx.fillStyle = "#16372e";
      for (const [label, longitude, latitude] of continents) {
        ctx.fillText(label, ...projection([longitude, latitude]));
      }
      if (width >= 500) {
        ctx.font = "12px system-ui, sans-serif";
        ctx.fillStyle = "#496159";
        for (const [label, longitude, latitude] of oceans) {
          ctx.fillText(label, ...projection([longitude, latitude]));
        }
      }
    }

    const halo = "#fffaf1";
    pins = [];
    for (const entry of entries) {
      const { location } = entry.place;
      if (round && geo.geoDistance(globeView.center, location) > Math.PI / 2) continue;
      const [px, py] = projection(location);
      if (px < 0 || px > width || py < 0 || py > height) continue;
      pins.push({ entry, x: px, y: py });
    }
    if (chinaProvinces && localDetail && inView(chinaProvinces)) {
      labelProvinces(projection, round ? globeView.center : null, width, height, halo);
    }
    for (const { entry, x: px, y: py } of pins) {
      if (entry !== active) {
        disk(px, py, 4, halo);
        disk(px, py, 2.65, colors.pin);
      }
    }
    const focused = pins.find(({ entry }) => entry === active);
    if (focused) {
      disk(focused.x, focused.y, 7, colors.pin);
      disk(focused.x, focused.y, 5.5, halo);
      disk(focused.x, focused.y, 3.7, colors.pin);
    }
    if (round && (!focused || Math.hypot(focused.x - x, focused.y - y) > 12)) {
      ctx.beginPath();
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        ctx.moveTo(x + dx * 3, y + dy * 3);
        ctx.lineTo(x + dx * 7, y + dy * 7);
      }
      ctx.lineWidth = 1;
      ctx.strokeStyle = colors.border;
      ctx.stroke();
    }
  }

  function labelProvinces(projection, center, width, height, halo) {
    const occupied = [];
    ctx.save();
    ctx.font = "650 12px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = halo;
    ctx.fillStyle = "#16372e";
    for (const [name, location] of administration.china.labels) {
      if (center && geo.geoDistance(center, location) > Math.PI / 2) continue;
      const [x, y] = projection(location);
      const half = ctx.measureText(name).width / 2 + 2;
      const position = [[x, y], [x, y - 13], [x, y + 13], [x - 12, y], [x + 12, y]].find(([left, top]) => {
        if (left - half < 7 || left + half > width - 7 || top < 11 || top > height - 16) return false;
        if (left + half > width - 62 && top < 152) return false;
        if (pins.some(({ x: px, y: py }) => Math.abs(px - left) < half + 4 && Math.abs(py - top) < 9)) return false;
        return !occupied.some(([px, py, pad]) => Math.abs(py - top) < 14 && Math.abs(px - left) < pad + half);
      });
      if (!position) continue;
      ctx.strokeText(name, ...position);
      ctx.fillText(name, ...position);
      occupied.push([...position, half]);
    }
    ctx.restore();
  }

  function hitTest(clientX, clientY, tolerance) {
    const { left, top } = canvas.getBoundingClientRect();
    let nearest = null;
    let distance = tolerance;
    for (const point of pins) {
      const gap = Math.hypot(point.x - (clientX - left), point.y - (clientY - top));
      if (gap < distance) {
        nearest = point.entry;
        distance = gap;
      }
    }
    return nearest;
  }

  return {
    setPlaces, draw, hitTest, provinceFor,
    provinceAreas, provinceByName,
    flatOffsetFor: (location) => flatUnit(location).map((coordinate) => -coordinate),
    get globeRadius() { return radius; },
    get flatScale() { return flat.scale(); },
  };
}
