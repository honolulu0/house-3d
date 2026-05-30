const appEl = document.querySelector("#app");
const photoInput = document.querySelector("#photoInput");
const importInput = document.querySelector("#importInput");

const THREE_MODULE_URL = "/static/vendor/three.module.min.js";
const wallNames = ["北墙", "东墙", "南墙", "西墙"];
const wallSides = ["north", "east", "south", "west"];
const sideLabel = {
  north: "北",
  east: "东",
  south: "南",
  west: "西",
};
const defaultOpeningImages = {
  door: "/static/defaults/door.jpg",
  window: "/static/defaults/arch-window.jpg",
};
const wallFaceRoles = ["auto", "inner", "outer", "merged"];
const wallFaceRoleLabel = {
  auto: "自动",
  inner: "内墙",
  outer: "外墙",
  merged: "合并墙",
};
const projectVersion = 4;
const materialSpec = {
  plywood: {
    height: 1.22,
    length: 2.44,
  },
  trim: {
    width: 0.055,
    length: 4,
    rows: 2,
  },
};
const legacyWallNames = new Set([
  "墙 A",
  "墙 B",
  "墙 C",
  "墙 D",
  "墙A",
  "墙B",
  "墙C",
  "墙D",
  "正前方墙",
  "右侧墙",
  "背后墙",
  "左侧墙",
]);
const planMetrics = {
  width: 960,
  height: 640,
  scale: 56,
  padding: 56,
  minRoomSize: 0.8,
};

let activePage = window.localStorage.getItem("woodPanelActivePage") || "model";
let layoutSnap = window.localStorage.getItem("woodPanelLayoutSnap") !== "false";
let sharedWallLink = window.localStorage.getItem("woodPanelSharedWallLink") !== "false";
let planZoom = Math.max(0.8, Math.min(2.2, Number(window.localStorage.getItem("woodPanelPlanZoom")) || 1.25));
let drawMode = false;
let selectedRoomId = null;
let selectedWallId = null;
let previewDrag = null;
let planDrag = null;
let modelOrbitDrag = null;
let state = null;
let saveTimer = null;
let saving = false;
let pendingPhotoWallId = null;
let pendingPhotoFace = "inside";
let buildingDialogOpen = false;
let mobileQuickOpen = false;
let threeModulePromise = null;
let THREE = null;
let modelScene = null;

function makeId(prefix) {
  return `${prefix}_${Math.random().toString(16).slice(2, 14)}`;
}

function defaultLayout(index) {
  const column = index % 3;
  const row = Math.floor(index / 3);
  return {
    x: column * 4.4,
    y: row * 3.8,
    width: 3.6,
    depth: 3,
    wallThickness: 0.12,
  };
}

function newWall(name) {
  return {
    id: makeId("wall"),
    name,
    length: "",
    height: "2.8",
    notes: "",
    faces: defaultWallFaces(),
    openings: [],
    photos: [],
  };
}

function defaultWallFaces() {
  return {
    inside: { noPanel: null, panelLength: "", photos: [] },
    outside: { role: "auto", noPanel: null, mergeLength: "", panelLength: "", photos: [] },
  };
}

function newRoom(index) {
  return {
    id: makeId("room"),
    name: `房间 ${index}`,
    notes: "",
    previewYaw: -28,
    layout: defaultLayout(index - 1),
    walls: wallNames.map(newWall),
  };
}

function newLayoutRoom(index) {
  const room = newRoom(index);
  syncRoomWallLengths(room, true);
  return room;
}

function newBuilding(index) {
  const room = newLayoutRoom(1);
  return {
    id: makeId("building"),
    name: `房子 ${index}`,
    notes: "",
    rooms: [room],
    activeRoomId: room.id,
  };
}

function normalizeProject(project) {
  const raw = project || {};
  const rawVersion = Number(raw.version) || 0;
  const firstBuilding = newBuilding(1);
  const merged = {
    version: projectVersion,
    projectName: "木墙板量房与布局建模",
    panelHeight: materialSpec.plywood.height,
    wastePercent: 10,
    board: {
      length: 2.4,
      width: 0.12,
      effectiveWidth: 0.115,
    },
    buildings: [],
    activeBuildingId: firstBuilding.id,
    rooms: [],
    activeRoomId: firstBuilding.activeRoomId,
    updatedAt: "",
    ...raw,
  };
  merged.version = projectVersion;
  if (rawVersion < projectVersion && Math.abs(numeric(raw.panelHeight) - 1.2) < 0.001) {
    merged.panelHeight = materialSpec.plywood.height;
  }

  merged.board = {
    length: 2.4,
    width: 0.12,
    effectiveWidth: 0.115,
    ...(merged.board || {}),
  };

  if (Array.isArray(raw.buildings) && raw.buildings.length > 0) {
    merged.buildings = raw.buildings;
  } else {
    const legacyRooms = Array.isArray(raw.rooms) && raw.rooms.length ? raw.rooms : firstBuilding.rooms;
    merged.buildings = [
      {
        id: makeId("building"),
        name: "房子 1",
        notes: "",
        rooms: legacyRooms,
        activeRoomId: merged.activeRoomId || legacyRooms[0]?.id,
      },
    ];
  }

  merged.buildings.forEach((building, buildingIndex) => {
    building.id = building.id || makeId("building");
    building.name = building.name || `房子 ${buildingIndex + 1}`;
    building.notes = building.notes || "";
    if (!Array.isArray(building.rooms) || building.rooms.length === 0) {
      building.rooms = [newLayoutRoom(1)];
    }
    building.rooms.forEach((room, roomIndex) => normalizeRoom(room, roomIndex));
    if (!building.rooms.some((room) => room.id === building.activeRoomId)) {
      building.activeRoomId = building.rooms[0].id;
    }
  });

  if (!merged.buildings.some((building) => building.id === merged.activeBuildingId)) {
    merged.activeBuildingId = merged.buildings[0].id;
  }

  const building = merged.buildings.find((item) => item.id === merged.activeBuildingId) || merged.buildings[0];
  merged.activeRoomId = building.activeRoomId;
  merged.rooms = building.rooms;
  return merged;
}

function normalizeRoom(room, roomIndex) {
    room.id = room.id || makeId("room");
    room.name = room.name || `房间 ${roomIndex + 1}`;
    room.notes = room.notes || "";
    room.previewYaw = Number.isFinite(Number(room.previewYaw)) ? Number(room.previewYaw) : -28;
    room.walls = Array.isArray(room.walls) ? room.walls : [];
    while (room.walls.length < 4) {
      room.walls.push(newWall(wallNames[room.walls.length] || `墙 ${room.walls.length + 1}`));
    }
    room.walls.forEach((wall, wallIndex) => {
      wall.id = wall.id || makeId("wall");
      wall.name = wall.name || wallNames[wallIndex] || `墙 ${wallIndex + 1}`;
      if (legacyWallNames.has(wall.name)) {
        wall.name = wallNames[wallIndex] || wall.name;
      }
      wall.length = wall.length ?? "";
      wall.height = wall.height ?? "2.8";
      wall.notes = wall.notes || "";
      wall.photos = Array.isArray(wall.photos) ? wall.photos : [];
      wall.faces = normalizeWallFaces(wall.faces, wall.photos);
      wall.openings = Array.isArray(wall.openings) ? wall.openings : [];
      wall.openings.forEach(normalizeOpening);
    });
    ensureRoomLayout(room, roomIndex);
}

function normalizePhotoList(photos) {
  return Array.isArray(photos) ? photos : [];
}

function normalizeWallFaces(faces, legacyPhotos = []) {
  const defaults = defaultWallFaces();
  const insideFace = faces?.inside || faces?.room || faces?.inner || {};
  const outsideFace = faces?.outside || faces?.opposite || faces?.outer || {};
  const legacyPhotoList = normalizePhotoList(legacyPhotos);
  return {
    inside: {
      ...defaults.inside,
      ...insideFace,
      noPanel: insideFace.noPanel === true ? true : insideFace.noPanel === false ? false : null,
      panelLength: insideFace.panelLength ?? insideFace.availableLength ?? "",
      photos: normalizePhotoList(insideFace.photos).length ? normalizePhotoList(insideFace.photos) : legacyPhotoList,
    },
    outside: {
      ...defaults.outside,
      ...outsideFace,
      role: wallFaceRoles.includes(outsideFace.role) ? outsideFace.role : defaults.outside.role,
      noPanel: outsideFace.noPanel === true ? true : outsideFace.noPanel === false ? false : null,
      mergeLength: outsideFace.mergeLength ?? "",
      panelLength: outsideFace.panelLength ?? outsideFace.availableLength ?? "",
      photos: normalizePhotoList(outsideFace.photos),
    },
  };
}

function normalizeOpening(opening) {
  opening.id = opening.id || makeId("opening");
  opening.type = ["door", "window", "other"].includes(opening.type) ? opening.type : "other";
  opening.label = opening.label || openingTypeLabel(opening.type);
  ensureOpeningTemplateImage(opening);
  if (opening.type === "window") {
    opening.shape = opening.shape || "arch";
    opening.archHeight = opening.archHeight ?? "45";
    opening.bottomLength = opening.bottomLength ?? "111";
    opening.rightSide = opening.rightSide ?? "106";
    opening.arcLength = opening.arcLength ?? "";
    opening.leftSide = opening.leftSide ?? "106";
    opening.frameWidth = opening.frameWidth ?? "111";
  }
  opening.offset = opening.offset ?? opening.position ?? "0";
  opening.width = opening.width ?? "";
  opening.height = opening.height ?? (opening.type === "door" ? "2.1" : "");
  if (opening.type === "window" && (!numeric(opening.width) || !numeric(opening.height))) {
    syncArchOpeningProjection(opening);
  }
  opening.sill = opening.sill ?? (opening.type === "window" ? "0.95" : "0");
  opening.count = opening.count ?? 1;
  opening.noPanel = opening.noPanel !== false;
  opening.linkId = opening.linkId || opening.id;
}

function ensureOpeningTemplateImage(opening) {
  if (opening && !opening.templateImage && defaultOpeningImages[opening.type]) {
    opening.templateImage = defaultOpeningImages[opening.type];
  }
}

function ensureRoomLayout(room, index) {
  const existing = room.layout || {};
  const fallback = defaultLayout(index);
  const width = numeric(room.walls[0]?.length) || numeric(room.walls[2]?.length) || numeric(existing.width) || fallback.width;
  const depth = numeric(room.walls[1]?.length) || numeric(room.walls[3]?.length) || numeric(existing.depth) || fallback.depth;
  room.layout = {
    ...fallback,
    ...existing,
    width,
    depth,
    wallThickness: numeric(existing.wallThickness) || fallback.wallThickness,
  };
  room.layout.x = Number.isFinite(Number(room.layout.x)) ? Number(room.layout.x) : fallback.x;
  room.layout.y = Number.isFinite(Number(room.layout.y)) ? Number(room.layout.y) : fallback.y;
  room.layout.width = Math.max(planMetrics.minRoomSize, numeric(room.layout.width) || fallback.width);
  room.layout.depth = Math.max(planMetrics.minRoomSize, numeric(room.layout.depth) || fallback.depth);
}

function syncRoomWallLengths(room, force = false) {
  if (!room?.layout || !Array.isArray(room.walls)) return;
  const width = formatNumber(room.layout.width);
  const depth = formatNumber(room.layout.depth);
  const pairs = [
    [0, width],
    [2, width],
    [1, depth],
    [3, depth],
  ];
  pairs.forEach(([index, value]) => {
    if (room.walls[index] && (force || !room.walls[index].length)) {
      room.walls[index].length = value;
    }
  });
}

function numeric(value) {
  const parsed = Number.parseFloat(String(value ?? "").replace(",", "."));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function numberValue(value, fallback = 0) {
  const parsed = Number.parseFloat(String(value ?? "").replace(",", "."));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function optionalNonNegativeNumber(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const parsed = Number.parseFloat(raw.replace(",", "."));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function formatNumber(value, digits = 2) {
  if (!Number.isFinite(Number(value))) return "0";
  return Number(value).toFixed(digits).replace(/\.?0+$/, "");
}

function clampNumber(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function openingTypeLabel(type) {
  if (type === "door") return "门";
  if (type === "window") return "窗";
  return "其他";
}

function isOpeningNoPanel(opening) {
  return opening?.noPanel !== false;
}

function isWallFaceNoPanel(wall, faceKey) {
  const mappedKey = faceKey === "room" ? "inside" : faceKey === "opposite" ? "outside" : faceKey;
  return wall?.faces?.[mappedKey]?.noPanel === true;
}

function defaultWallFaceNoPanel(faceKey, role) {
  if (faceKey === "outside") return role === "outer";
  return false;
}

function wallFaceNoPanel(wall, faceKey, role) {
  return wall?.faces?.[faceKey]?.noPanel ?? defaultWallFaceNoPanel(faceKey, role);
}

function setWallFaceRole(wall, faceKey, role) {
  wall.faces = normalizeWallFaces(wall.faces);
  wall.faces[faceKey].role = role;
  wall.faces[faceKey].noPanel = role === "auto" ? null : defaultWallFaceNoPanel(faceKey, role);
}

function splitMergedWall(wallId) {
  const wall = findWall(wallId);
  const room = findRoomForWall(wallId);
  if (!wall || !room) return;
  const wallIndexValue = wallIndex(room, wallId);
  const gap = 0.3;
  const links = sharedWallLinksFor(room, wallIndexValue);
  links.forEach((link) => {
    const direction = [
      { x: 0, y: -gap },
      { x: gap, y: 0 },
      { x: 0, y: gap },
      { x: -gap, y: 0 },
    ][wallIndexValue] || { x: gap, y: 0 };
    link.room.layout.x += direction.x;
    link.room.layout.y += direction.y;
    clampLayout(link.room);
    if (roomsShareWall(room, link.room)) {
      room.layout.x -= direction.x;
      room.layout.y -= direction.y;
      clampLayout(room);
    }
  });
  refreshMetrics();
  renderPlanOnly();
  renderModelPropertiesOnly();
  requestModelRender();
  scheduleSave();
}

function wallOppositeRole(wall, room, wallIndexValue) {
  const configured = wall?.faces?.outside?.role || wall?.faces?.opposite?.role || "auto";
  if (configured !== "auto") return configured;
  return sharedWallLinksFor(room, wallIndexValue).length ? "merged" : "outer";
}

function wallFaceCount(wall, room, wallIndexValue) {
  const oppositeRole = wallOppositeRole(wall, room, wallIndexValue);
  const wallLength = wallLengthForRoom(room, wall);
  const insideFaceCount = !wallFaceNoPanel(wall, "inside", oppositeRole) && effectiveInsidePanelLength(wall, room, wallIndexValue) > 0 ? 1 : 0;
  const outsideFaceCount = !wallFaceNoPanel(wall, "outside", oppositeRole) && effectiveOutsidePanelLength(wall, room, wallIndexValue, oppositeRole) > 0 ? 1 : 0;
  if (!wallLength) return 0;
  return insideFaceCount + outsideFaceCount;
}

function wallMergeLength(wall, room, wallIndexValue) {
  const manual = optionalNonNegativeNumber(wall?.faces?.outside?.mergeLength ?? wall?.faces?.opposite?.mergeLength);
  if (manual !== null) return manual;
  const segment = wallSegment(room, wallIndexValue);
  const sharedLength = sharedWallLinksFor(room, wallIndexValue).reduce((sum, link) => sum + Math.max(0, link.overlapEnd - link.overlapStart), 0);
  return sharedLength || Math.max(0, segment.end - segment.start);
}

function openingNoPanelLength(opening, wallLength) {
  if (!isOpeningNoPanel(opening)) return 0;
  const width = Math.min(numeric(opening.width), wallLength);
  const count = Math.max(1, Math.floor(numeric(opening.count) || 1));
  return width * count;
}

function wallOpeningNoPanelLength(wall, wallLength) {
  return Math.min(
    wallLength,
    (wall?.openings || []).reduce((sum, opening) => sum + openingNoPanelLength(opening, wallLength), 0),
  );
}

function effectiveWallPanelLength(wall, room, wallIndexValue) {
  const wallLength = wallLengthForRoom(room, wall);
  const oppositeRole = wallOppositeRole(wall, room, wallIndexValue);
  const mergeLength = oppositeRole === "merged" ? Math.min(wallLength, wallMergeLength(wall, room, wallIndexValue)) : 0;
  const insideAvailableLength = effectiveInsidePanelLength(wall, room, wallIndexValue);
  const insideLength = wallFaceNoPanel(wall, "inside", oppositeRole) ? 0 : insideAvailableLength;
  const outsideAvailableLength = effectiveOutsidePanelLength(wall, room, wallIndexValue, oppositeRole);
  const outsideLength = wallFaceNoPanel(wall, "outside", oppositeRole) ? 0 : outsideAvailableLength;
  const openingLength = wallOpeningNoPanelLength(wall, wallLength);
  const insideFinalLength = Math.max(0, insideLength - openingLength);
  const outsideFinalLength = Math.max(0, outsideLength - openingLength);
  return {
    insideAvailableLength,
    insideLength,
    insideFinalLength,
    outsideLength,
    outsideFinalLength,
    outsideAvailableLength,
    openingLength,
    mergeLength,
    totalLength: insideLength + outsideLength,
    faceCount: wallFaceCount(wall, room, wallIndexValue),
    oppositeRole,
  };
}

function defaultOutsidePanelLength(wall, room, wallIndexValue, role = wallOppositeRole(wall, room, wallIndexValue)) {
  const wallLength = wallLengthForRoom(room, wall);
  const mergeLength = role === "merged" ? Math.min(wallLength, wallMergeLength(wall, room, wallIndexValue)) : 0;
  return Math.max(0, wallLength - mergeLength);
}

function effectiveInsidePanelLength(wall, room, wallIndexValue) {
  const wallLength = wallLengthForRoom(room, wall);
  const manualLength = optionalNonNegativeNumber(wall?.faces?.inside?.panelLength);
  return clampNumber(manualLength ?? wallLength, 0, wallLength);
}

function effectiveOutsidePanelLength(wall, room, wallIndexValue, role = wallOppositeRole(wall, room, wallIndexValue)) {
  const wallLength = wallLengthForRoom(room, wall);
  const manualLength = optionalNonNegativeNumber(wall?.faces?.outside?.panelLength);
  return clampNumber(manualLength ?? defaultOutsidePanelLength(wall, room, wallIndexValue, role), 0, wallLength);
}

function wallFaceLengthInputValue(wall, faceKey, defaultLength) {
  const value = wall?.faces?.[faceKey]?.panelLength ?? "";
  return String(value).trim() === "" ? formatNumber(defaultLength) : value;
}

function wallFacePhotos(wall, faceKey) {
  if (!wall) return [];
  wall.faces = normalizeWallFaces(wall.faces, wall.photos);
  return wall.faces[faceKey]?.photos || [];
}

function firstWallFacePhoto(wall, faceKey) {
  return wallFacePhotos(wall, faceKey)[0] || null;
}

function wallFaceTextureLabel(faceKey) {
  return faceKey === "outside" ? "外面" : "内面";
}

function wallFaceControlsHtml(wall, room, wallIndexValue, compact = false) {
  const oppositeRole = wallOppositeRole(wall, room, wallIndexValue);
  const sharedLinks = sharedWallLinksFor(room, wallIndexValue);
  const lengths = effectiveWallPanelLength(wall, room, wallIndexValue);
  const mergeLength = wall?.faces?.outside?.mergeLength ?? "";
  const defaultInsideLength = wallLengthForRoom(room, wall);
  const defaultOutsideLength = defaultOutsidePanelLength(wall, room, wallIndexValue, oppositeRole);
  const displayMergeLength = String(mergeLength).trim() === "" ? formatNumber(lengths.mergeLength) : mergeLength;
  const insidePanelActive = lengths.insideLength > 0;
  const outsidePanelActive = lengths.outsideLength > 0;
  const mergeLengthInput = oppositeRole === "merged"
    ? `<input data-wall-face-field="mergeLength" data-wall-face="outside" data-wall-id="${html(wall.id)}" inputmode="decimal" value="${html(displayMergeLength)}" placeholder="${html(formatNumber(wallMergeLength(wall, room, wallIndexValue)))}" />`
    : `<input inputmode="decimal" value="0" disabled />`;
  const classes = compact ? "wall-face-controls compact" : "wall-face-controls";
  return `
    <div class="${classes}">
      <label>墙体类型
        <select data-wall-face-role="outside" data-wall-id="${html(wall.id)}">
          <option value="auto" ${wall.faces.outside.role === "auto" ? "selected" : ""}>自动（当前${wallFaceRoleLabel[oppositeRole]}）</option>
          <option value="inner" ${wall.faces.outside.role === "inner" ? "selected" : ""}>内墙：内外都可铺</option>
          <option value="outer" ${wall.faces.outside.role === "outer" ? "selected" : ""}>外墙：外默认不铺</option>
          <option value="merged" ${wall.faces.outside.role === "merged" ? "selected" : ""}>合并墙：外按剩余长度</option>
        </select>
      </label>
      <label>合并长度(m)
        ${mergeLengthInput}
      </label>
      ${
        oppositeRole === "merged" && sharedLinks.length
          ? `<button class="wall-face-split" data-action="split-merged-wall" data-wall-id="${html(wall.id)}">拆分合并墙</button>`
          : ""
      }
      <label class="wall-face-length${insidePanelActive ? " panel-active" : ""}">内可铺长度(m)
        <input data-wall-face-field="panelLength" data-wall-face="inside" data-wall-id="${html(wall.id)}" inputmode="decimal" value="${html(wallFaceLengthInputValue(wall, "inside", defaultInsideLength))}" placeholder="${html(formatNumber(defaultInsideLength))}" />
        <span>最终可铺 ${formatNumber(lengths.insideFinalLength)}m</span>
      </label>
      <label class="wall-face-length${outsidePanelActive ? " panel-active" : ""}">外可铺长度(m)
        <input data-wall-face-field="panelLength" data-wall-face="outside" data-wall-id="${html(wall.id)}" inputmode="decimal" value="${html(wallFaceLengthInputValue(wall, "outside", defaultOutsideLength))}" placeholder="${html(formatNumber(defaultOutsideLength))}" />
        <span>最终可铺 ${formatNumber(lengths.outsideFinalLength)}m</span>
      </label>
      <label class="check-control${insidePanelActive ? " panel-active" : ""}">
        <input type="checkbox" data-wall-face-check="noPanel" data-wall-face="inside" data-wall-id="${html(wall.id)}" ${wallFaceNoPanel(wall, "inside", oppositeRole) ? "checked" : ""} />
        <span>内不设置木墙板</span>
      </label>
      <label class="check-control${outsidePanelActive ? " panel-active" : ""}">
        <input type="checkbox" data-wall-face-check="noPanel" data-wall-face="outside" data-wall-id="${html(wall.id)}" ${wallFaceNoPanel(wall, "outside", oppositeRole) ? "checked" : ""} />
        <span>外不设置木墙板</span>
      </label>
    </div>
  `;
}

function openingDefaults(type) {
  if (type === "door") {
    return {
      width: "0.95",
      height: "2.1",
      sill: "0",
      templateImage: defaultOpeningImages.door,
    };
  }
  if (type === "window") {
    return {
      label: "圆弧拱窗",
      shape: "arch",
      width: "1.11",
      height: "1.51",
      sill: "0.95",
      archHeight: "45",
      bottomLength: "111",
      rightSide: "106",
      arcLength: "",
      leftSide: "106",
      frameWidth: "111",
      templateImage: defaultOpeningImages.window,
    };
  }
  return { width: "0.5", height: "0.5", sill: "0" };
}

function archProjection(opening) {
  const widthCm = numeric(opening.bottomLength) || numeric(opening.frameWidth);
  const sideCm = Math.max(numeric(opening.leftSide), numeric(opening.rightSide));
  const heightCm = sideCm + numeric(opening.archHeight);
  return {
    width: widthCm ? formatNumber(widthCm / 100, 3) : "",
    height: heightCm ? formatNumber(heightCm / 100, 3) : "",
  };
}

function isArchDimensionField(field) {
  return ["archHeight", "bottomLength", "rightSide", "arcLength", "leftSide", "frameWidth"].includes(field);
}

function syncArchOpeningProjection(opening) {
  if (opening?.type !== "window" || opening.shape !== "arch") return;
  const projection = archProjection(opening);
  if (projection.width) opening.width = projection.width;
  if (projection.height) opening.height = projection.height;
}

function html(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function activeRoom() {
  return state.rooms.find((room) => room.id === state.activeRoomId) || state.rooms[0];
}

function activeBuilding() {
  return state.buildings.find((building) => building.id === state.activeBuildingId) || state.buildings[0];
}

function setActiveBuilding(buildingId) {
  const building = state.buildings.find((item) => item.id === buildingId);
  if (!building) return;
  state.activeBuildingId = building.id;
  state.rooms = building.rooms;
  state.activeRoomId = building.activeRoomId;
  selectedRoomId = state.activeRoomId;
  mobileQuickOpen = false;
  ensureSelection();
}

function allRooms() {
  return state.buildings.flatMap((building) => building.rooms.map((room) => ({ building, room })));
}

function roomsForRoom(room) {
  return state.buildings.find((building) => building.rooms.some((candidate) => candidate.id === room?.id))?.rooms || state.rooms;
}

function selectedRoom() {
  return state.rooms.find((room) => room.id === selectedRoomId) || activeRoom();
}

function selectedWall() {
  const room = selectedRoom();
  return room?.walls.find((wall) => wall.id === selectedWallId) || room?.walls[0] || null;
}

function ensureSelection() {
  if (!state?.rooms?.length) return;
  const building = activeBuilding();
  state.rooms = building.rooms;
  if (!state.rooms.some((room) => room.id === state.activeRoomId)) {
    state.activeRoomId = building.activeRoomId || state.rooms[0].id;
  }
  if (!state.rooms.some((room) => room.id === selectedRoomId)) {
    selectedRoomId = state.activeRoomId || state.rooms[0].id;
  }
  const room = selectedRoom();
  if (!room?.walls.some((wall) => wall.id === selectedWallId)) {
    selectedWallId = room?.walls[0]?.id || null;
  }
  building.activeRoomId = selectedRoomId;
  state.activeRoomId = selectedRoomId;
}

function findWall(wallId) {
  for (const room of state.rooms) {
    const wall = room.walls.find((candidate) => candidate.id === wallId);
    if (wall) return wall;
  }
  return null;
}

function findRoomForWall(wallId) {
  return state.rooms.find((room) => room.walls.some((wall) => wall.id === wallId)) || null;
}

function findOpening(wallId, openingId) {
  const wall = findWall(wallId);
  return wall?.openings.find((opening) => opening.id === openingId) || null;
}

function wallIndex(room, wallId) {
  return room?.walls.findIndex((wall) => wall.id === wallId) ?? -1;
}

function wallLengthForRoom(room, wall) {
  const index = wallIndex(room, wall?.id);
  if (index === 0 || index === 2) return numeric(room.layout.width) || numeric(wall?.length);
  if (index === 1 || index === 3) return numeric(room.layout.depth) || numeric(wall?.length);
  return numeric(wall?.length);
}

function setWallLengthFromModel(room, wall, value) {
  const parsed = Math.max(planMetrics.minRoomSize, numeric(value) || planMetrics.minRoomSize);
  const index = wallIndex(room, wall.id);
  if (index === 0 || index === 2) {
    room.layout.width = parsed;
  }
  if (index === 1 || index === 3) {
    room.layout.depth = parsed;
  }
  syncRoomWallLengths(room, true);
}

function calcOpening(opening, faceMultiplier = 1) {
  if (!isOpeningNoPanel(opening)) return 0;
  const panelHeight = panelHeightMeters();
  const width = numeric(opening.width);
  const height = numeric(opening.height);
  const sill = numeric(opening.sill);
  const count = Math.max(1, Math.floor(numeric(opening.count) || 1));
  const bottom = Math.max(0, sill);
  const top = bottom + height;
  const overlapHeight = Math.max(0, Math.min(panelHeight, top) - Math.max(0, bottom));
  return width * overlapHeight * count * faceMultiplier;
}

function openingExportText(opening) {
  const base = [
    opening.label || openingTypeLabel(opening.type),
    `位置${opening.offset || 0}`,
    `宽${opening.width || 0}`,
    `高${opening.height || 0}`,
    `离地${opening.sill || 0}`,
    `数${opening.count || 1}`,
    isOpeningNoPanel(opening) ? "不铺木墙板" : "铺木墙板",
  ];
  if (opening.type === "window" && opening.shape === "arch") {
    base.push(`圆弧拱: 高${opening.archHeight || 0}cm 底长${opening.bottomLength || 0}cm 右侧${opening.rightSide || 0}cm 长${opening.arcLength || 0}cm 左侧${opening.leftSide || 0}cm 宽${opening.frameWidth || 0}cm`);
  }
  if (opening.templateImage) {
    base.push(`参考图${opening.templateImage}`);
  }
  return base.join(" ");
}

function panelHeightMeters() {
  return numeric(state?.panelHeight) || materialSpec.plywood.height;
}

function gridSquareSide(panelHeight = panelHeightMeters()) {
  const side = (panelHeight - (materialSpec.trim.rows + 1) * materialSpec.trim.width) / materialSpec.trim.rows;
  return Math.max(0, side);
}

function gridTrimMaterial(panelLength, panelHeight = panelHeightMeters()) {
  const length = Math.max(0, Number(panelLength) || 0);
  const squareSide = gridSquareSide(panelHeight);
  const trimWidth = materialSpec.trim.width;
  const moduleLength = squareSide + trimWidth;
  const gridColumns = squareSide > 0 && moduleLength > 0 && length > trimWidth
    ? Math.max(0, Math.floor((length - trimWidth) / moduleLength))
    : 0;
  const gridDecoratedLength = gridColumns > 0 ? gridColumns * squareSide + (gridColumns + 1) * trimWidth : 0;
  const trimHorizontalLength = length > 0 ? (materialSpec.trim.rows + 1) * length : 0;
  const trimVerticalLength = gridColumns > 0 ? (gridColumns + 1) * materialSpec.trim.rows * squareSide : 0;
  return {
    gridSquareSide: squareSide,
    gridColumns,
    squareCount: gridColumns * materialSpec.trim.rows,
    gridDecoratedLength,
    gridUnusedLength: Math.max(0, length - gridDecoratedLength),
    trimHorizontalLength,
    trimVerticalLength,
    trimLength: trimHorizontalLength + trimVerticalLength,
  };
}

function finalizeMaterialTotals(total) {
  const plywoodSheets = total.panelLength > 0 ? Math.ceil(total.panelLength / materialSpec.plywood.length) : 0;
  const plywoodRemainderLength = Math.max(0, plywoodSheets * materialSpec.plywood.length - total.panelLength);
  const trimSticks = total.trimLength > 0 ? Math.ceil(total.trimLength / materialSpec.trim.length) : 0;
  const trimRemainderLength = Math.max(0, trimSticks * materialSpec.trim.length - total.trimLength);
  const squareSide = gridSquareSide();
  const trimRemainderUsablePieces = squareSide > 0 ? Math.floor(trimRemainderLength / squareSide) : 0;
  const trimRemainderUsableLength = trimRemainderUsablePieces * squareSide;
  return {
    ...total,
    purchase: total.net,
    boards: plywoodSheets,
    plywoodSheets,
    plywoodRemainderLength,
    trimSticks,
    trimRemainderLength,
    trimRemainderUsablePieces,
    trimRemainderUsableLength,
    trimRemainderShortLength: Math.max(0, trimRemainderLength - trimRemainderUsableLength),
  };
}

function calcWall(wall, room = findRoomForWall(wall.id)) {
  const panelHeight = panelHeightMeters();
  const index = wallIndex(room, wall?.id);
  const panelLengthData = room && index >= 0 ? effectiveWallPanelLength(wall, room, index) : { totalLength: numeric(wall.length), faceCount: 1, mergeLength: 0, oppositeRole: "outer" };
  const gross = panelLengthData.totalLength * panelHeight;
  const deduction = (wall?.openings || []).reduce((sum, opening) => sum + calcOpening(opening, panelLengthData.faceCount), 0);
  const net = Math.max(0, gross - deduction);
  const wallPanelLength = panelHeight > 0 ? net / panelHeight : 0;
  const trim = gridTrimMaterial(wallPanelLength, panelHeight);
  return {
    ...finalizeMaterialTotals({
      ...emptyAreaTotals(),
      gross,
      deduction,
      net,
      panelLength: wallPanelLength,
      ...trim,
    }),
    ...panelLengthData,
    panelLength: wallPanelLength,
  };
}

function calcRoom(room) {
  return finalizeMaterialTotals(room.walls.reduce(
    (total, wall) => {
      const value = calcWall(wall, room);
      return addAreaTotals(total, value);
    },
    emptyAreaTotals(),
  ));
}

function addAreaTotals(total, value) {
  total.gross += value.gross;
  total.deduction += value.deduction;
  total.net += value.net;
  total.panelLength += value.panelLength;
  total.squareCount += value.squareCount;
  total.gridColumns += value.gridColumns;
  total.gridDecoratedLength += value.gridDecoratedLength;
  total.gridUnusedLength += value.gridUnusedLength;
  total.trimHorizontalLength += value.trimHorizontalLength;
  total.trimVerticalLength += value.trimVerticalLength;
  total.trimLength += value.trimLength;
  return total;
}

function emptyAreaTotals() {
  return {
    gross: 0,
    deduction: 0,
    net: 0,
    purchase: 0,
    boards: 0,
    panelLength: 0,
    squareCount: 0,
    gridColumns: 0,
    gridDecoratedLength: 0,
    gridUnusedLength: 0,
    trimHorizontalLength: 0,
    trimVerticalLength: 0,
    trimLength: 0,
  };
}

function calcBuilding(building) {
  return finalizeMaterialTotals(building.rooms.reduce((total, room) => addAreaTotals(total, calcRoom(room)), emptyAreaTotals()));
}

function calcProject() {
  return finalizeMaterialTotals(allRooms().reduce(
    (total, { room }) => addAreaTotals(total, calcRoom(room)),
    emptyAreaTotals(),
  ));
}

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    headers: options.body instanceof FormData ? undefined : { "Content-Type": "application/json" },
    ...options,
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `HTTP ${response.status}`);
  }
  return response.json();
}

function setSyncState(label) {
  const target = document.querySelector("[data-sync-state]");
  if (target) target.textContent = label;
}

function scheduleSave() {
  window.clearTimeout(saveTimer);
  setSyncState("待保存");
  saveTimer = window.setTimeout(saveProject, 500);
}

async function saveProject() {
  if (!state || saving) return;
  saving = true;
  setSyncState("保存中");
  try {
    const result = await requestJson("/api/project", {
      method: "PUT",
      body: JSON.stringify({ project: projectForSave() }),
    });
    state.updatedAt = result.project.updatedAt;
    state.version = projectVersion;
    setSyncState("已保存");
  } catch (error) {
    console.error(error);
    setSyncState("保存失败");
  } finally {
    saving = false;
  }
}

function projectForSave() {
  const building = activeBuilding();
  if (building) {
    building.activeRoomId = state.activeRoomId;
  }
  return {
    ...state,
    version: projectVersion,
    rooms: undefined,
  };
}

async function loadProject() {
  const result = await requestJson("/api/project");
  const needsMigration = !Array.isArray(result.project?.buildings) || result.project.version !== projectVersion;
  state = normalizeProject(result.project);
  selectedRoomId = state.activeRoomId;
  ensureSelection();
  const sharedOpeningsChanged = syncAllSharedOpenings();
  render();
  if (needsMigration || sharedOpeningsChanged) {
    scheduleSave();
  }
}

function render() {
  if (!state) return;
  ensureSelection();
  appEl.innerHTML = `
    ${headerHtml()}
    ${activePage === "model" ? modelPageHtml() : recordPageHtml()}
    ${buildingDialogOpen ? buildingDialogHtml() : ""}
    <div class="footer-space"></div>
  `;
  if (activePage === "model") {
    centerPlanScroll();
    mountModelScene();
  } else {
    stopModelScene();
    refreshMetrics();
  }
}

function headerHtml() {
  return `
    <header class="topbar">
      <div class="brand-row">
        <div>
          <h1 data-project-title>${html(state.projectName)}</h1>
          <label class="compact-label">项目名称
            <input data-project-field="projectName" value="${html(state.projectName)}" />
          </label>
        </div>
        <div class="sync-state" data-sync-state>已保存</div>
      </div>
      <div class="topbar-controls">
        <div class="page-switch" role="tablist">
          <button class="${activePage === "model" ? "active" : ""}" data-action="switch-page" data-page="model">布局建模</button>
          <button class="${activePage === "record" ? "active" : ""}" data-action="switch-page" data-page="record">用量记录</button>
        </div>
        <div class="actions">
          ${
            activePage === "model"
              ? `
                <button class="primary" data-action="add-building">新增房子</button>
                <button class="primary" data-action="layout-add-room">新增房间</button>
                <button class="${drawMode ? "active" : ""}" data-action="layout-toggle-draw">绘制</button>
                <button class="blue" data-action="export-excel">Excel</button>
                <button data-action="export-json">备份</button>
                <button data-action="import-json">导入</button>
              `
              : `
                <button class="primary" data-action="add-room">新增</button>
                <button class="blue" data-action="export-excel">Excel</button>
                <button data-action="export-json">备份</button>
                <button data-action="import-json">导入</button>
              `
          }
        </div>
      </div>
    </header>
  `;
}

function recordPageHtml() {
  const room = activeRoom();
  return `
    <div class="layout">
      <aside class="rooms panel">
        <section class="section">
          <div class="section-title">
            <h2>房子</h2>
            <button data-action="add-building">新增房子</button>
          </div>
          <div class="room-tabs">
            ${state.buildings.map(buildingTabHtml).join("")}
          </div>
          <div class="section-title">
            <h2>房间</h2>
          </div>
          <div class="room-tabs">
            ${state.rooms.map(roomTabHtml).join("")}
          </div>
          <div class="metrics">
            ${metricHtml("项目护墙板", "project-net", true)}
            ${metricHtml("三合板", "project-purchase", false)}
            ${metricHtml("木条", "project-boards", false)}
            ${metricHtml("房间数", "project-rooms", false)}
          </div>
        </section>
      </aside>

      <main>
        ${materialSettingsHtml()}
        ${roomHtml(room)}
      </main>
    </div>
  `;
}

function materialSettingsHtml() {
  const squareSide = gridSquareSide();
  return `
    <section class="panel section material-settings">
      <div class="section-title">
        <h2>板材参数</h2>
      </div>
      <div class="settings">
        <label>护墙板高度(m)
          <input data-project-field="panelHeight" inputmode="decimal" value="${html(state.panelHeight)}" />
        </label>
        <div class="setting-note">
          <strong>${formatNumber(materialSpec.plywood.height)}m × ${formatNumber(materialSpec.plywood.length)}m</strong>
          <span>三合板规格</span>
        </div>
        <div class="setting-note">
          <strong>${formatNumber(materialSpec.trim.width * 100, 1)}cm × ${formatNumber(materialSpec.trim.length)}m</strong>
          <span>木条规格</span>
        </div>
        <div class="setting-note">
          <strong data-grid-square-side>${formatNumber(squareSide * 100, 2)}cm</strong>
          <span>正方形边长</span>
        </div>
      </div>
    </section>
  `;
}

function roomTabHtml(room) {
  const activeClass = room.id === state.activeRoomId ? " active" : "";
  return `<button class="room-tab${activeClass}" data-action="select-room" data-room-id="${html(room.id)}">
    <span data-room-label="${html(room.id)}">${html(room.name)}</span>
  </button>`;
}

function buildingTabHtml(building) {
  const activeClass = building.id === state.activeBuildingId ? " active" : "";
  return `<button class="room-tab${activeClass}" data-action="select-building" data-building-id="${html(building.id)}">
    <span data-building-label="${html(building.id)}">${html(building.name)}</span>
  </button>`;
}

function buildingDialogHtml() {
  return `
    <div class="modal-backdrop" data-action="close-building-dialog">
      <section class="modal-card" role="dialog" aria-modal="true" aria-label="新增房子" data-modal-card>
        <div class="section-title">
          <h2>新增房子</h2>
          <button data-action="close-building-dialog">关闭</button>
        </div>
        <div class="create-options">
          <button class="primary create-option" data-action="create-building-empty">
            <strong>空房子</strong>
            <span>新建一栋，包含一个默认房间。</span>
          </button>
          ${state.buildings.map(buildingCloneOptionHtml).join("")}
        </div>
      </section>
    </div>
  `;
}

function buildingCloneOptionHtml(building) {
  const roomCount = Array.isArray(building.rooms) ? building.rooms.length : 0;
  return `
    <button class="create-option" data-action="clone-building" data-source-building-id="${html(building.id)}">
      <strong>复制 ${html(building.name)}</strong>
      <span>${roomCount} 个房间，包含布局、墙体尺寸、门窗和贴图。</span>
    </button>
  `;
}

function metricHtml(label, key, emphasis) {
  return `<div class="metric${emphasis ? " emphasis" : ""}">
    <strong data-metric="${key}">0</strong>
    <span>${label}</span>
  </div>`;
}

function roomHtml(room) {
  return `
    <section class="panel section">
      <div class="section-title">
        <h2 data-room-heading>${html(room.name)}</h2>
        ${state.rooms.length > 1 ? `<button class="danger" data-action="delete-room" data-room-id="${html(room.id)}">删除房间</button>` : ""}
      </div>
      <div class="room-form">
        <label>房间名称
          <input data-room-field="name" value="${html(room.name)}" />
        </label>
        <label>备注
          <input data-room-field="notes" value="${html(room.notes)}" placeholder="例如：主卧，东侧有窗" />
        </label>
      </div>
      <div class="metrics">
        ${metricHtml("本房间护墙板", "room-net", true)}
        ${metricHtml("方格", "room-deduction", false)}
        ${metricHtml("三合板", "room-purchase", false)}
        ${metricHtml("木条", "room-boards", false)}
      </div>
      <div class="notice">方格按两行计算，不足一格的墙长和短木条余料暂不参与本次用量。</div>
    </section>

    ${roomPreviewHtml(room)}

    <section class="walls">
      ${room.walls.map(wallHtml).join("")}
    </section>
  `;
}

function roomPreviewHtml(room) {
  const walls = room.walls;
  const yaw = Number.isFinite(Number(room.previewYaw)) ? Number(room.previewYaw) : -28;
  return `
    <section class="panel section preview-panel">
      <div class="section-title">
        <h2>记录预览</h2>
        <div class="preview-actions">
          <button data-action="rotate-preview" data-delta="-45">左转</button>
          <button data-action="reset-preview">重置</button>
          <button data-action="rotate-preview" data-delta="45">右转</button>
        </div>
      </div>
      <div class="room-stage">
        <div class="room-box" style="${previewBoxStyle(room, yaw)}">
          ${previewWallHtml(walls[0], "front")}
          ${previewWallHtml(walls[1], "right")}
          ${previewWallHtml(walls[2], "back")}
          ${previewWallHtml(walls[3], "left")}
          <div class="preview-floor"><span>地面</span></div>
        </div>
      </div>
    </section>
  `;
}

function previewBoxStyle(room, yaw) {
  const heights = room.walls.map((wall) => numeric(wall.height)).filter((value) => value > 0);
  const averageHeight = heights.length ? heights.reduce((sum, value) => sum + value, 0) / heights.length : 2.8;
  const heightPx = Math.max(132, Math.min(220, Math.round((averageHeight / 2.8) * 164)));
  const floorTop = Math.max(52, heightPx - 90);
  return `--room-yaw: ${yaw}deg; --room-h: ${heightPx}px; --room-floor-top: ${floorTop}px`;
}

function applyPreviewBoxStyle(room) {
  const box = document.querySelector(".room-box");
  if (!box) return;
  const yaw = Number.isFinite(Number(room.previewYaw)) ? Number(room.previewYaw) : -28;
  box.style.cssText = previewBoxStyle(room, yaw);
}

function previewWallHtml(wall, side) {
  const photo = firstWallFacePhoto(wall, "inside");
  const imageStyle = photo?.url ? ` style="background-image: url('${html(photo.url)}')"` : "";
  const filled = photo?.url ? " has-photo" : "";
  return `
    <div class="preview-wall ${side}${filled}" data-preview-wall-id="${html(wall?.id || "")}"${imageStyle}>
      <span>${html(wall?.name || "")}</span>
    </div>
  `;
}

function wallHtml(wall) {
  const room = findRoomForWall(wall.id);
  const wallIndexValue = wallIndex(room, wall.id);
  return `
    <article class="wall-card" data-wall-id="${html(wall.id)}">
      <div class="wall-head">
        <div>
          <h3>${html(wall.name)}</h3>
          <label>墙面方位
            <input data-wall-field="name" data-wall-id="${html(wall.id)}" value="${html(wall.name)}" />
          </label>
          <label>墙长(m)
            <input data-wall-field="length" data-wall-id="${html(wall.id)}" inputmode="decimal" value="${html(wall.length)}" placeholder="例如 3.60" />
          </label>
          <label>墙高(m)
            <input data-wall-field="height" data-wall-id="${html(wall.id)}" inputmode="decimal" value="${html(wall.height)}" placeholder="例如 2.80" />
          </label>
        </div>
        <button data-action="choose-photo" data-wall-id="${html(wall.id)}" data-wall-face="inside">拍照</button>
      </div>
      <div class="wall-stats">
        <div class="wall-stat"><strong data-wall-metric="${html(wall.id)}:gross">0㎡</strong><span>护墙板</span></div>
        <div class="wall-stat"><strong data-wall-metric="${html(wall.id)}:deduction">0个</strong><span>方格</span></div>
        <div class="wall-stat"><strong data-wall-metric="${html(wall.id)}:boards">0根</strong><span>木条</span></div>
      </div>
      <div class="section">
        <label>墙面备注
          <input data-wall-field="notes" data-wall-id="${html(wall.id)}" value="${html(wall.notes)}" placeholder="例如：左侧门，右侧窗" />
        </label>
        ${room ? wallFaceControlsHtml(wall, room, wallIndexValue) : ""}

        <div class="section-title">
          <h3>门窗</h3>
          ${openingActionButtonsHtml(wall)}
        </div>
        ${openingsEditorHtml(wall)}

        <div class="section-title">
          <h3>照片</h3>
        </div>
        ${wallFaceTexturesHtml(wall)}
      </div>
    </article>
  `;
}

function openingHtml(wall, opening) {
  const fallbackLabel = openingTypeLabel(opening.type);
  const templateImage = openingTemplateImageHtml(opening);
  const archFields =
    opening.type === "window" && opening.shape === "arch"
      ? `
        <div class="opening-arch-fields">
          <label>拱高(cm)
            <input data-opening-field="archHeight" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.archHeight)}" />
          </label>
          <label>底长(cm)
            <input data-opening-field="bottomLength" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.bottomLength)}" />
          </label>
          <label>右侧(cm)
            <input data-opening-field="rightSide" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.rightSide)}" />
          </label>
          <label>拱长(cm)
            <input data-opening-field="arcLength" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.arcLength)}" />
          </label>
          <label>左侧(cm)
            <input data-opening-field="leftSide" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.leftSide)}" />
          </label>
          <label>宽(cm)
            <input data-opening-field="frameWidth" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.frameWidth)}" />
          </label>
        </div>
      `
      : "";
  return `
    <div class="opening-row" data-opening-id="${html(opening.id)}">
      ${templateImage}
      <div class="opening-main">
        <label>名称
          <input data-opening-field="label" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" value="${html(opening.label || fallbackLabel)}" />
        </label>
        <button class="danger" data-action="delete-opening" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}">删除</button>
      </div>
      <div class="opening-fields">
        <label>距墙起点(m)
          <input data-opening-field="offset" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.offset ?? 0)}" />
        </label>
        <label>宽(m)
          <input data-opening-field="width" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.width)}" />
        </label>
        <label>高(m)
          <input data-opening-field="height" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.height)}" />
        </label>
        <label>离地(m)
          <input data-opening-field="sill" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.sill)}" />
        </label>
        <label>数量
          <input data-opening-field="count" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="numeric" value="${html(opening.count || 1)}" />
        </label>
      </div>
      ${archFields}
      <label class="check-control opening-check">
        <input type="checkbox" data-opening-check="noPanel" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" ${isOpeningNoPanel(opening) ? "checked" : ""} />
        <span>不设置木墙板</span>
      </label>
    </div>
  `;
}

function openingActionButtonsHtml(wall) {
  return `
    <div class="segmented opening-actions">
      <button data-action="add-opening" data-type="door" data-wall-id="${html(wall.id)}">门</button>
      <button data-action="add-opening" data-type="window" data-wall-id="${html(wall.id)}">窗</button>
      <button data-action="add-opening" data-type="other" data-wall-id="${html(wall.id)}">其他</button>
    </div>
  `;
}

function openingsEditorHtml(wall) {
  return `
    <div class="opening-list">
      ${wall.openings.length ? wall.openings.map((opening) => openingHtml(wall, opening)).join("") : '<div class="empty">暂无门窗记录。</div>'}
    </div>
  `;
}

function quickOpeningHtml(wall, opening) {
  const fallbackLabel = openingTypeLabel(opening.type);
  const templateImage = openingTemplateImageHtml(opening);
  const archFields =
    opening.type === "window" && opening.shape === "arch"
      ? `
        <div class="quick-arch-fields">
          <label>底长(cm)
            <input data-opening-field="bottomLength" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.bottomLength)}" />
          </label>
          <label>拱高(cm)
            <input data-opening-field="archHeight" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.archHeight)}" />
          </label>
          <label>左侧(cm)
            <input data-opening-field="leftSide" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.leftSide)}" />
          </label>
          <label>右侧(cm)
            <input data-opening-field="rightSide" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.rightSide)}" />
          </label>
          <label>拱长(cm)
            <input data-opening-field="arcLength" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.arcLength)}" />
          </label>
          <label>宽(cm)
            <input data-opening-field="frameWidth" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.frameWidth)}" />
          </label>
        </div>
      `
      : "";
  return `
    <div class="quick-opening-row" data-opening-id="${html(opening.id)}">
      ${templateImage}
      <div class="quick-opening-head">
        <input data-opening-field="label" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" value="${html(opening.label || fallbackLabel)}" />
        <button class="danger" data-action="delete-opening" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}">删除</button>
      </div>
      <div class="quick-opening-fields">
        <label>位置(m)
          <input data-opening-field="offset" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.offset ?? 0)}" />
        </label>
        <label>宽(m)
          <input data-opening-field="width" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.width)}" />
        </label>
        <label>高(m)
          <input data-opening-field="height" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.height)}" />
        </label>
        <label>离地(m)
          <input data-opening-field="sill" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" inputmode="decimal" value="${html(opening.sill)}" />
        </label>
      </div>
      ${archFields}
      <label class="check-control opening-check">
        <input type="checkbox" data-opening-check="noPanel" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" ${isOpeningNoPanel(opening) ? "checked" : ""} />
        <span>不设置木墙板</span>
      </label>
    </div>
  `;
}

function openingTemplateImageHtml(opening) {
  if (!opening.templateImage) return "";
  return `
    <div class="opening-template">
      <img src="${html(opening.templateImage)}" alt="${html(opening.label || openingTypeLabel(opening.type))}" loading="lazy" />
      <span>默认参考图</span>
    </div>
  `;
}

function quickOpeningsHtml(wall) {
  return `
    <div class="quick-openings">
      <div class="quick-opening-title">
        <strong>门窗</strong>
        <div class="quick-opening-actions">
          <button data-action="add-opening" data-type="door" data-wall-id="${html(wall.id)}">门</button>
          <button data-action="add-opening" data-type="window" data-wall-id="${html(wall.id)}">窗</button>
          <button data-action="add-opening" data-type="other" data-wall-id="${html(wall.id)}">其他</button>
        </div>
      </div>
      <div class="quick-opening-list">
        ${wall.openings.length ? wall.openings.map((opening) => quickOpeningHtml(wall, opening)).join("") : '<div class="empty">暂无门窗。</div>'}
      </div>
    </div>
  `;
}

function photoHtml(wall, photo, faceKey = "inside") {
  return `
    <div class="photo">
      <img src="${html(photo.url)}" alt="${html(photo.name || `${wall.name}${wallFaceTextureLabel(faceKey)}贴图`)}" loading="lazy" />
      <button class="danger" data-action="delete-photo" data-wall-id="${html(wall.id)}" data-wall-face="${html(faceKey)}" data-photo-id="${html(photo.id)}">删除</button>
    </div>
  `;
}

function wallFaceTextureHtml(wall, faceKey) {
  const photos = wallFacePhotos(wall, faceKey);
  const firstPhoto = photos[0];
  const label = wallFaceTextureLabel(faceKey);
  return `
    <div class="texture-face">
      <div class="texture-face-head">
        <strong>${label}贴图</strong>
        <button class="primary" data-action="choose-photo" data-wall-id="${html(wall.id)}" data-wall-face="${html(faceKey)}">上传${label}</button>
      </div>
      ${
        firstPhoto
          ? `<div class="texture-chip"><img src="${html(firstPhoto.url)}" alt="${html(wall.name)}${label}贴图" /><span>${html(firstPhoto.name || `${label}墙面贴图`)}</span></div>`
          : `<div class="empty">暂无${label}贴图</div>`
      }
      <div class="photos texture-gallery">
        ${photos.length ? photos.map((photo) => photoHtml(wall, photo, faceKey)).join("") : ""}
      </div>
    </div>
  `;
}

function wallFaceTexturesHtml(wall) {
  return `
    <div class="texture-faces">
      ${wallFaceTextureHtml(wall, "inside")}
      ${wallFaceTextureHtml(wall, "outside")}
    </div>
  `;
}

function wallAreaSummaryHtml() {
  return `
    <section class="wall-area-panel panel section">
      <div class="section-title wall-area-head">
        <h2>护墙板材料汇总</h2>
        <div class="wall-area-actions">
          <label>护墙板高度(m)
            <input data-project-field="panelHeight" inputmode="decimal" value="${html(state.panelHeight)}" />
          </label>
          <button class="blue" data-action="export-excel">导出Excel</button>
        </div>
      </div>
      <div data-wall-area-summary>
        ${wallAreaSummaryRowsHtml()}
      </div>
    </section>
  `;
}

function wallAreaSummaryRowsHtml() {
  const project = calcProject();
  const rooms = allRooms();
  const buildingRows = state.buildings.map((building) => {
    const value = calcBuilding(building);
    return `
      <tr>
        <td>${html(building.name)}</td>
        <td>${building.rooms.length}</td>
        <td><strong>${formatNumber(value.panelLength)}</strong></td>
        <td>${formatNumber(value.net)}</td>
        <td>${value.plywoodSheets}</td>
        <td>${formatNumber(value.plywoodRemainderLength)}</td>
        <td>${value.squareCount}</td>
        <td>${formatNumber(value.trimLength)}</td>
        <td>${value.trimSticks}</td>
      </tr>
    `;
  });
  const roomRows = rooms.map(({ building, room }) => {
    const value = calcRoom(room);
    return `
      <tr>
        <td>${html(building.name)}</td>
        <td>${html(room.name)}</td>
        <td>${room.walls.length}</td>
        <td><strong>${formatNumber(value.panelLength)}</strong></td>
        <td>${formatNumber(value.net)}</td>
        <td>${value.plywoodSheets}</td>
        <td>${formatNumber(value.plywoodRemainderLength)}</td>
        <td>${value.squareCount}</td>
        <td>${formatNumber(value.trimLength)}</td>
        <td>${value.trimSticks}</td>
      </tr>
    `;
  });
  const rows = rooms.flatMap(({ building, room }) =>
    room.walls.map((wall, index) => {
      const value = calcWall(wall, room);
      return `
        <tr>
          <td>${html(building.name)}</td>
          <td>${html(room.name)}</td>
          <td>${sideLabel[wallSides[index]] || index + 1}｜${html(wall.name)}</td>
          <td>${formatNumber(wallLengthForRoom(room, wall))}</td>
          <td>${formatNumber(value.insideFinalLength)}</td>
          <td>${formatNumber(value.outsideFinalLength)}</td>
          <td><strong>${formatNumber(value.panelLength)}</strong></td>
          <td>${formatNumber(value.net)}</td>
          <td>${value.plywoodSheets}</td>
          <td>${formatNumber(value.plywoodRemainderLength)}</td>
          <td>${value.squareCount}</td>
          <td>${formatNumber(value.gridUnusedLength)}</td>
          <td>${formatNumber(value.trimLength)}</td>
          <td>${value.trimSticks}</td>
        </tr>
      `;
    }),
  );
  return `
    <div class="wall-area-total">
      <strong>全部房子</strong>
      <span>${state.buildings.length}栋 / ${rooms.length}间</span>
      <span>总长度 ${formatNumber(project.panelLength)}m</span>
      <span>护墙板 ${formatNumber(project.net)}㎡</span>
      <span>三合板 ${project.plywoodSheets}张</span>
      <span>三合板余长 ${formatNumber(project.plywoodRemainderLength)}m</span>
      <span>方格 ${project.squareCount}个</span>
      <span>木条 ${project.trimSticks}根</span>
      <span>木条余料 ${formatNumber(project.trimRemainderLength)}m</span>
      <span>短余料 ${formatNumber(project.trimRemainderShortLength)}m</span>
    </div>
    <h3 class="wall-area-subtitle">房子汇总</h3>
    <div class="wall-area-table compact">
      <table>
        <thead>
          <tr>
            <th>房子</th>
            <th>房间数</th>
            <th>护墙板长度m</th>
            <th>护墙板面积㎡</th>
            <th>三合板张</th>
            <th>三合板余长m</th>
            <th>方格个</th>
            <th>木条用量m</th>
            <th>木条根</th>
          </tr>
        </thead>
        <tbody>${buildingRows.join("")}</tbody>
      </table>
    </div>
    <h3 class="wall-area-subtitle">房间汇总</h3>
    <div class="wall-area-table compact">
      <table>
        <thead>
          <tr>
            <th>房子</th>
            <th>房间</th>
            <th>墙面数</th>
            <th>护墙板长度m</th>
            <th>护墙板面积㎡</th>
            <th>三合板张</th>
            <th>三合板余长m</th>
            <th>方格个</th>
            <th>木条用量m</th>
            <th>木条根</th>
          </tr>
        </thead>
        <tbody>${roomRows.join("")}</tbody>
      </table>
    </div>
    <h3 class="wall-area-subtitle">墙面明细</h3>
    <div class="wall-area-table">
      <table>
        <thead>
          <tr>
            <th>房子</th>
            <th>房间</th>
            <th>墙面</th>
            <th>墙长m</th>
            <th>内最终m</th>
            <th>外最终m</th>
            <th>护墙板长度m</th>
            <th>护墙板面积㎡</th>
            <th>三合板张</th>
            <th>三合板余长m</th>
            <th>方格个</th>
            <th>未成格长度m</th>
            <th>木条用量m</th>
            <th>木条根</th>
          </tr>
        </thead>
        <tbody>${rows.join("")}</tbody>
      </table>
    </div>
  `;
}

function modelPageHtml() {
  const building = activeBuilding();
  const room = selectedRoom();
  const wall = selectedWall();
  const totalArea = state.rooms.reduce((sum, item) => sum + numeric(item.layout.width) * numeric(item.layout.depth), 0);
  return `
    <main class="model-page${mobileQuickOpen ? " quick-open" : ""}">
      <section class="model-summary">
        <div class="metric emphasis">
          <strong>${state.buildings.length}栋</strong>
          <span>项目房子</span>
        </div>
        <div class="metric">
          <strong>${state.rooms.length}间</strong>
          <span>${html(building.name)}房间</span>
        </div>
        <div class="metric">
          <strong>${formatNumber(totalArea)}㎡</strong>
          <span>当前栋面积</span>
        </div>
        <label class="toggle-control">
          <input type="checkbox" data-action="layout-toggle-snap" ${layoutSnap ? "checked" : ""} />
          <span>吸附</span>
        </label>
        <label class="toggle-control">
          <input type="checkbox" data-action="layout-toggle-shared" ${sharedWallLink ? "checked" : ""} />
          <span>共墙联动</span>
        </label>
      </section>

      <section class="building-panel panel section">
        <div class="section-title">
          <h2>房子</h2>
          <div class="building-actions">
            <button data-action="add-building">新增房子</button>
            <button class="danger" data-action="delete-building" ${state.buildings.length <= 1 ? "disabled" : ""}>删除当前栋</button>
          </div>
        </div>
        <div class="building-row">
          ${state.buildings.map(buildingTabHtml).join("")}
        </div>
        <div class="room-form">
          <label>房子名称
            <input data-building-field="name" value="${html(building.name)}" />
          </label>
          <label>备注
            <input data-building-field="notes" value="${html(building.notes)}" placeholder="例如：1号楼，东侧户型" />
          </label>
        </div>
      </section>

      <section class="model-workbench">
        <div class="plan-panel">
          ${mobileLayoutSwitcherHtml(building)}
          <div class="section-title">
            <h2>平面布局</h2>
            <div class="plan-actions">
              <button data-action="plan-zoom" data-delta="0.15">放大</button>
              <button data-action="plan-fit">适中</button>
              <button data-action="plan-zoom" data-delta="-0.15">缩小</button>
              <button class="danger" data-action="layout-delete-room" ${state.rooms.length <= 1 ? "disabled" : ""}>删除房间</button>
            </div>
          </div>
          ${planSvgHtml()}
        </div>
        <aside class="model-properties panel" data-model-properties>
          ${modelPropertiesHtml(room, wall)}
        </aside>
      </section>

      <section class="mobile-quick-entry${mobileQuickOpen ? " open" : ""}" data-mobile-quick>
        ${mobileQuickOpen ? mobileQuickHtml(room, wall) : ""}
      </section>

      ${wallAreaSummaryHtml()}

      <section class="model-view-band">
        <div class="model-view-head">
          <h2>3D 模型</h2>
          <div class="preview-actions">
            <button data-action="model-zoom" data-delta="-1">放大</button>
            <button data-action="model-reset">回正</button>
            <button data-action="model-zoom" data-delta="1">缩小</button>
          </div>
        </div>
        <div class="model-viewport" data-model-viewport>
          <canvas data-model-canvas></canvas>
        </div>
      </section>
    </main>
  `;
}

function mobileLayoutSwitcherHtml(building) {
  return `
    <div class="mobile-layout-switcher">
      <div class="mobile-switch-row">
        <label>房子
          <select data-mobile-building-select>
            ${state.buildings.map((item) => `<option value="${html(item.id)}" ${item.id === state.activeBuildingId ? "selected" : ""}>${html(item.name)}</option>`).join("")}
          </select>
        </label>
        <button class="primary" data-action="layout-add-room">新增房间</button>
      </div>
      <div class="mobile-room-tabs">
        ${building.rooms.map(roomTabHtml).join("")}
      </div>
    </div>
  `;
}

function mobileQuickHtml(room, wall) {
  if (!room || !wall) return "";
  return `
    <div class="quick-head">
      <div>
        <strong>快速录入</strong>
        <span>${html(room.name)}｜${html(wall.name)}</span>
      </div>
      <button data-action="mobile-quick-close">关闭</button>
    </div>
    <div class="quick-grid">
      <label>房间宽(m)
        <input data-layout-room-field="width" inputmode="decimal" value="${html(formatNumber(room.layout.width))}" />
      </label>
      <label>房间深(m)
        <input data-layout-room-field="depth" inputmode="decimal" value="${html(formatNumber(room.layout.depth))}" />
      </label>
      <label class="wide">当前墙面
        <select data-layout-wall-select>
          ${room.walls
            .map((item, index) => `<option value="${html(item.id)}" ${item.id === wall.id ? "selected" : ""}>${sideLabel[wallSides[index]] || index + 1}｜${html(item.name)}</option>`)
            .join("")}
        </select>
      </label>
      <label>墙宽(m)
        <input data-layout-wall-length data-wall-id="${html(wall.id)}" inputmode="decimal" value="${html(formatNumber(wallLengthForRoom(room, wall)))}" />
      </label>
      <label>墙高(m)
        <input data-wall-field="height" data-wall-id="${html(wall.id)}" inputmode="decimal" value="${html(wall.height)}" />
      </label>
      <div class="quick-texture-actions wide">
        <button class="primary" data-action="choose-photo" data-wall-id="${html(wall.id)}" data-wall-face="inside">内面传图</button>
        <button class="primary" data-action="choose-photo" data-wall-id="${html(wall.id)}" data-wall-face="outside">外面传图</button>
      </div>
    </div>
    ${wallFaceControlsHtml(wall, room, wallIndex(room, wall.id), true)}
    ${quickOpeningsHtml(wall)}
  `;
}

function modelPropertiesHtml(room, wall) {
  if (!room || !wall) return "";
  const sideIndex = wallIndex(room, wall.id);
  return `
    <section class="section">
      <div class="section-title">
        <h2>房间</h2>
      </div>
      <div class="property-grid">
        <label>房间名称
          <input data-room-field="name" value="${html(room.name)}" />
        </label>
        <label>墙厚(m)
          <input data-layout-room-field="wallThickness" inputmode="decimal" value="${html(formatNumber(room.layout.wallThickness))}" />
        </label>
        <label>X(m)
          <input data-layout-room-field="x" inputmode="decimal" value="${html(formatNumber(room.layout.x))}" />
        </label>
        <label>Y(m)
          <input data-layout-room-field="y" inputmode="decimal" value="${html(formatNumber(room.layout.y))}" />
        </label>
        <label>宽(m)
          <input data-layout-room-field="width" inputmode="decimal" value="${html(formatNumber(room.layout.width))}" />
        </label>
        <label>深(m)
          <input data-layout-room-field="depth" inputmode="decimal" value="${html(formatNumber(room.layout.depth))}" />
        </label>
      </div>
    </section>

    <section class="section">
      <div class="section-title">
        <h2>墙体</h2>
      </div>
      <label>当前墙面
        <select data-layout-wall-select>
          ${room.walls
            .map((item, index) => `<option value="${html(item.id)}" ${item.id === wall.id ? "selected" : ""}>${sideLabel[wallSides[index]] || index + 1}｜${html(item.name)}</option>`)
            .join("")}
        </select>
      </label>
      <div class="property-grid">
        <label>墙名
          <input data-wall-field="name" data-wall-id="${html(wall.id)}" value="${html(wall.name)}" />
        </label>
        <label>墙宽(m)
          <input data-layout-wall-length data-wall-id="${html(wall.id)}" inputmode="decimal" value="${html(formatNumber(wallLengthForRoom(room, wall)))}" />
        </label>
        <label>墙高(m)
          <input data-wall-field="height" data-wall-id="${html(wall.id)}" inputmode="decimal" value="${html(wall.height)}" />
        </label>
        <label>备注
          <input data-wall-field="notes" data-wall-id="${html(wall.id)}" value="${html(wall.notes)}" />
        </label>
      </div>
      ${wallFaceControlsHtml(wall, room, sideIndex)}
      ${wallFaceTexturesHtml(wall)}
    </section>

    <section class="section">
      <div class="section-title">
        <h2>门窗</h2>
        ${openingActionButtonsHtml(wall)}
      </div>
      ${openingsEditorHtml(wall)}
    </section>
  `;
}

function planSvgHtml() {
  const scale = currentPlanScale();
  const view = planViewport();
  const canvas = planCanvasSize(view);
  return `
    <div class="plan-scroll" data-plan-scroll>
      <svg class="plan-svg" data-plan-svg viewBox="${view.x} ${view.y} ${view.width} ${view.height}" style="width: ${canvas.width}px; height: ${canvas.height}px" role="img" aria-label="房间平面布局">
        <defs>
          <pattern id="plan-grid" width="${scale}" height="${scale}" patternUnits="userSpaceOnUse">
            <path d="M ${scale} 0 L 0 0 0 ${scale}" fill="none" stroke="rgba(99,112,106,0.18)" stroke-width="1" />
          </pattern>
        </defs>
        <rect class="plan-bg" x="${view.x}" y="${view.y}" width="${view.width}" height="${view.height}" fill="url(#plan-grid)" />
        <g data-plan-layer>
          ${planLayerHtml()}
        </g>
      </svg>
    </div>
  `;
}

function currentPlanScale() {
  return planMetrics.scale;
}

function planViewport() {
  const scale = currentPlanScale();
  const rooms = state?.rooms?.length ? state.rooms : [];
  const minX = Math.min(...rooms.map((room) => room.layout.x * scale + planMetrics.padding));
  const minY = Math.min(...rooms.map((room) => room.layout.y * scale + planMetrics.padding));
  const maxX = Math.max(...rooms.map((room) => (room.layout.x + room.layout.width) * scale + planMetrics.padding));
  const maxY = Math.max(...rooms.map((room) => (room.layout.y + room.layout.depth) * scale + planMetrics.padding));
  const margin = 110;
  const rawWidth = Math.max(680, maxX - minX + margin * 2);
  const rawHeight = Math.max(520, maxY - minY + margin * 2);
  const width = rawWidth / planZoom;
  const height = rawHeight / planZoom;
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;
  return {
    x: centerX - width / 2,
    y: centerY - height / 2,
    width,
    height,
  };
}

function planCanvasSize(view) {
  return {
    width: Math.max(1180, Math.round(view.width * 1.35)),
    height: Math.max(780, Math.round(view.height * 1.35)),
  };
}

function centerPlanScroll() {
  const scroll = document.querySelector("[data-plan-scroll]");
  if (!scroll) return;
  requestAnimationFrame(() => {
    const room = selectedRoom();
    const view = planViewport();
    const canvas = planCanvasSize(view);
    const scale = currentPlanScale();
    if (!room?.layout) {
      scroll.scrollLeft = Math.max(0, (scroll.scrollWidth - scroll.clientWidth) / 2);
      scroll.scrollTop = Math.max(0, (scroll.scrollHeight - scroll.clientHeight) / 2);
      return;
    }
    const roomCenterX = (room.layout.x + room.layout.width / 2) * scale + planMetrics.padding;
    const roomCenterY = (room.layout.y + room.layout.depth / 2) * scale + planMetrics.padding;
    const canvasX = ((roomCenterX - view.x) / view.width) * canvas.width;
    const canvasY = ((roomCenterY - view.y) / view.height) * canvas.height;
    scroll.scrollLeft = Math.max(0, Math.min(scroll.scrollWidth - scroll.clientWidth, canvasX - scroll.clientWidth / 2));
    scroll.scrollTop = Math.max(0, Math.min(scroll.scrollHeight - scroll.clientHeight, canvasY - scroll.clientHeight / 2));
  });
}

function planLayerHtml() {
  const orderedRooms = state.rooms.filter((room) => room.id !== selectedRoomId);
  const active = state.rooms.find((room) => room.id === selectedRoomId);
  if (active) orderedRooms.push(active);
  return `
    ${orderedRooms.map(planRoomHtml).join("")}
    ${drawPreviewHtml()}
  `;
}

function roomEdges(room) {
  return {
    left: room.layout.x,
    right: room.layout.x + room.layout.width,
    top: room.layout.y,
    bottom: room.layout.y + room.layout.depth,
  };
}

function overlapLength(a1, a2, b1, b2) {
  return Math.min(a2, b2) - Math.max(a1, b1);
}

function roomsShareWall(roomA, roomB, tolerance = 0.08) {
  if (!roomA || !roomB || roomA.id === roomB.id) return false;
  const a = roomEdges(roomA);
  const b = roomEdges(roomB);
  const verticalTouch = Math.abs(a.right - b.left) <= tolerance || Math.abs(b.right - a.left) <= tolerance;
  const verticalOverlap = overlapLength(a.top, a.bottom, b.top, b.bottom) > tolerance;
  const horizontalTouch = Math.abs(a.bottom - b.top) <= tolerance || Math.abs(b.bottom - a.top) <= tolerance;
  const horizontalOverlap = overlapLength(a.left, a.right, b.left, b.right) > tolerance;
  return (verticalTouch && verticalOverlap) || (horizontalTouch && horizontalOverlap);
}

function wallSegment(room, wallIndexValue) {
  const edges = roomEdges(room);
  if (wallIndexValue === 0) {
    return { orientation: "h", fixed: edges.top, start: edges.left, end: edges.right, wallIndex: wallIndexValue };
  }
  if (wallIndexValue === 1) {
    return { orientation: "v", fixed: edges.right, start: edges.top, end: edges.bottom, wallIndex: wallIndexValue };
  }
  if (wallIndexValue === 2) {
    return { orientation: "h", fixed: edges.bottom, start: edges.left, end: edges.right, wallIndex: wallIndexValue };
  }
  return { orientation: "v", fixed: edges.left, start: edges.top, end: edges.bottom, wallIndex: wallIndexValue };
}

function oppositeWallIndex(index) {
  return [2, 3, 0, 1][index] ?? -1;
}

function sharedWallLinksFor(room, wallIndexValue, tolerance = 0.08) {
  const source = wallSegment(room, wallIndexValue);
  return roomsForRoom(room)
    .filter((candidate) => candidate.id !== room.id)
    .map((candidate) => {
      const targetIndex = oppositeWallIndex(wallIndexValue);
      const target = wallSegment(candidate, targetIndex);
      if (source.orientation !== target.orientation) return null;
      if (Math.abs(source.fixed - target.fixed) > tolerance) return null;
      const overlapStart = Math.max(source.start, target.start);
      const overlapEnd = Math.min(source.end, target.end);
      if (overlapEnd - overlapStart <= tolerance) return null;
      return {
        room: candidate,
        wall: candidate.walls[targetIndex],
        wallIndex: targetIndex,
        overlapStart,
        overlapEnd,
        sourceSegment: source,
        targetSegment: target,
      };
    })
    .filter(Boolean);
}

function mirroredOpeningOffset(opening, sourceRoom, sourceWallIndex, targetRoom, targetWallIndex) {
  const sourceSegment = wallSegment(sourceRoom, sourceWallIndex);
  const targetSegment = wallSegment(targetRoom, targetWallIndex);
  const openingWidth = numeric(opening.width);
  const globalOpeningStart = sourceSegment.start + numberValue(opening.offset, 0);
  const nextOffset = globalOpeningStart - targetSegment.start;
  return formatNumber(clampNumber(nextOffset, 0, Math.max(0, targetSegment.end - targetSegment.start - openingWidth)), 3);
}

function linkedRoomIds(startRoomId) {
  if (!sharedWallLink) return [startRoomId];
  const visited = new Set([startRoomId]);
  const queue = [startRoomId];
  while (queue.length) {
    const currentId = queue.shift();
    const currentRoom = state.rooms.find((room) => room.id === currentId);
    state.rooms.forEach((room) => {
      if (!visited.has(room.id) && roomsShareWall(currentRoom, room)) {
        visited.add(room.id);
        queue.push(room.id);
      }
    });
  }
  return [...visited];
}

function snapshotRoomLayouts() {
  return Object.fromEntries(state.rooms.map((room) => [room.id, { ...room.layout }]));
}

function roomEdgesFromLayout(layout) {
  return {
    left: layout.x,
    right: layout.x + layout.width,
    top: layout.y,
    bottom: layout.y + layout.depth,
  };
}

function planRoomHtml(room) {
  const scale = currentPlanScale();
  const x = room.layout.x * scale + planMetrics.padding;
  const y = room.layout.y * scale + planMetrics.padding;
  const width = room.layout.width * scale;
  const height = room.layout.depth * scale;
  const activeClass = room.id === selectedRoomId ? " active" : "";
  const linkedClass = room.id !== selectedRoomId && linkedRoomIds(selectedRoomId).includes(room.id) ? " linked" : "";
  return `
    <g class="plan-room${activeClass}${linkedClass}" data-plan-room-id="${html(room.id)}">
      <rect class="plan-room-shape" x="${x}" y="${y}" width="${width}" height="${height}" rx="5" />
      <text class="plan-room-label" x="${x + width / 2}" y="${y + height / 2}">${html(room.name)}</text>
      ${planWallLineHtml(room, 0, x, y, width, height)}
      ${planWallLineHtml(room, 1, x, y, width, height)}
      ${planWallLineHtml(room, 2, x, y, width, height)}
      ${planWallLineHtml(room, 3, x, y, width, height)}
      ${planPanelFaceLinesHtml(room, 0, x, y, width, height)}
      ${planPanelFaceLinesHtml(room, 1, x, y, width, height)}
      ${planPanelFaceLinesHtml(room, 2, x, y, width, height)}
      ${planPanelFaceLinesHtml(room, 3, x, y, width, height)}
      ${planOpeningMarkersHtml(room, 0, x, y, width, height)}
      ${planOpeningMarkersHtml(room, 1, x, y, width, height)}
      ${planOpeningMarkersHtml(room, 2, x, y, width, height)}
      ${planOpeningMarkersHtml(room, 3, x, y, width, height)}
      ${room.id === selectedRoomId ? resizeHandlesHtml(room, x, y, width, height) : ""}
    </g>
  `;
}

function planWallLineHtml(room, index, x, y, width, height) {
  const wall = room.walls[index];
  const selected = wall.id === selectedWallId ? " selected" : "";
  const points = [
    [x, y, x + width, y],
    [x + width, y, x + width, y + height],
    [x, y + height, x + width, y + height],
    [x, y, x, y + height],
  ][index];
  return `<line class="plan-wall-line${selected}" data-plan-wall-id="${html(wall.id)}" data-plan-room-id="${html(room.id)}" x1="${points[0]}" y1="${points[1]}" x2="${points[2]}" y2="${points[3]}" />`;
}

function planPanelFaceLinesHtml(room, index, x, y, width, height) {
  const wall = room.walls[index];
  const lengths = effectiveWallPanelLength(wall, room, index);
  const trim = 8;
  const offset = 9;
  const lines = [];
  const addLine = (faceKey, x1, y1, x2, y2) => {
    lines.push(`<line class="plan-panel-face ${faceKey}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><title>${html(wallFaceTextureLabel(faceKey))}铺木墙板</title></line>`);
  };
  if (lengths.insideFinalLength > 0) {
    if (index === 0) addLine("inside", x + trim, y + offset, x + width - trim, y + offset);
    if (index === 1) addLine("inside", x + width - offset, y + trim, x + width - offset, y + height - trim);
    if (index === 2) addLine("inside", x + trim, y + height - offset, x + width - trim, y + height - offset);
    if (index === 3) addLine("inside", x + offset, y + trim, x + offset, y + height - trim);
  }
  if (lengths.outsideFinalLength > 0) {
    if (index === 0) addLine("outside", x + trim, y - offset, x + width - trim, y - offset);
    if (index === 1) addLine("outside", x + width + offset, y + trim, x + width + offset, y + height - trim);
    if (index === 2) addLine("outside", x + trim, y + height + offset, x + width - trim, y + height + offset);
    if (index === 3) addLine("outside", x - offset, y + trim, x - offset, y + height - trim);
  }
  return lines.join("");
}

function planOpeningMarkersHtml(room, index, x, y, width, height) {
  const wall = room.walls[index];
  if (!wall?.openings?.length) return "";
  const wallLengthPx = index === 0 || index === 2 ? width : height;
  const wallLengthM = wallLengthForRoom(room, wall);
  if (!wallLengthM || !wallLengthPx) return "";
  return wall.openings.map((opening) => planOpeningMarkerHtml(opening, index, x, y, width, height, wallLengthM, wallLengthPx, room.id, wall.id)).join("");
}

function planOpeningMarkerHtml(opening, index, x, y, width, height, wallLengthM, wallLengthPx, roomId, wallId) {
  const openingWidthM = numeric(opening.width);
  const markerWidth = Math.max(10, Math.min(wallLengthPx, (Math.min(openingWidthM || 0.12, wallLengthM) / wallLengthM) * wallLengthPx));
  const offsetPx = clampNumber((numberValue(opening.offset, 0) / wallLengthM) * wallLengthPx, 0, Math.max(0, wallLengthPx - markerWidth));
  const half = 4;
  const type = ["door", "window"].includes(opening.type) ? opening.type : "other";
  const panelClass = isOpeningNoPanel(opening) ? " no-panel" : " panel-kept";
  const label = `${opening.label || openingTypeLabel(opening.type)} ${formatNumber(numberValue(opening.offset, 0))}m`;
  const attrs = `data-plan-opening-id="${html(opening.id)}" data-plan-wall-id="${html(wallId)}" data-plan-wall-index="${index}" data-plan-room-id="${html(roomId)}"`;
  if (index === 0) {
    return `<rect class="plan-opening ${type}${panelClass}" ${attrs} x="${x + offsetPx}" y="${y - half}" width="${markerWidth}" height="${half * 2}" rx="3"><title>${html(label)}</title></rect>`;
  }
  if (index === 1) {
    return `<rect class="plan-opening ${type}${panelClass}" ${attrs} x="${x + width - half}" y="${y + offsetPx}" width="${half * 2}" height="${markerWidth}" rx="3"><title>${html(label)}</title></rect>`;
  }
  if (index === 2) {
    return `<rect class="plan-opening ${type}${panelClass}" ${attrs} x="${x + offsetPx}" y="${y + height - half}" width="${markerWidth}" height="${half * 2}" rx="3"><title>${html(label)}</title></rect>`;
  }
  return `<rect class="plan-opening ${type}${panelClass}" ${attrs} x="${x - half}" y="${y + offsetPx}" width="${half * 2}" height="${markerWidth}" rx="3"><title>${html(label)}</title></rect>`;
}

function resizeHandlesHtml(room, x, y, width, height) {
  const size = 14;
  return [
    ["nw", x, y],
    ["ne", x + width, y],
    ["se", x + width, y + height],
    ["sw", x, y + height],
  ]
    .map(
      ([corner, hx, hy]) =>
        `<rect class="resize-handle" data-resize-corner="${corner}" data-resize-room-id="${html(room.id)}" x="${hx - size / 2}" y="${hy - size / 2}" width="${size}" height="${size}" rx="3" />`,
    )
    .join("");
}

function drawPreviewHtml() {
  if (!planDrag?.preview) {
    return `<rect class="draw-preview" data-draw-preview hidden />`;
  }
  const rect = planRectToSvg(planDrag.preview);
  return `<rect class="draw-preview" data-draw-preview x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" rx="5" />`;
}

function planRectToSvg(rect) {
  const scale = currentPlanScale();
  return {
    x: rect.x * scale + planMetrics.padding,
    y: rect.y * scale + planMetrics.padding,
    width: rect.width * scale,
    height: rect.depth * scale,
  };
}

function svgPoint(svg, event) {
  const scale = currentPlanScale();
  const point = svg.createSVGPoint();
  point.x = event.clientX;
  point.y = event.clientY;
  const transformed = point.matrixTransform(svg.getScreenCTM().inverse());
  return {
    x: (transformed.x - planMetrics.padding) / scale,
    y: (transformed.y - planMetrics.padding) / scale,
  };
}

function snapValue(value) {
  if (!layoutSnap) return value;
  return Math.round(value * 4) / 4;
}

function snapMoveDeltaToRoomEdges(startLayouts, movingRoomIds, deltaX, deltaY, threshold = 0.18) {
  if (!layoutSnap) return { x: deltaX, y: deltaY, snappedX: false, snappedY: false };
  const movingIds = new Set(movingRoomIds);
  const movingLayouts = movingRoomIds.map((id) => startLayouts[id]).filter(Boolean);
  if (!movingLayouts.length) return { x: deltaX, y: deltaY, snappedX: false, snappedY: false };
  const movedEdges = movingLayouts.reduce(
    (edges, layout) => {
      const next = roomEdgesFromLayout({ ...layout, x: layout.x + deltaX, y: layout.y + deltaY });
      return {
        left: Math.min(edges.left, next.left),
        right: Math.max(edges.right, next.right),
        top: Math.min(edges.top, next.top),
        bottom: Math.max(edges.bottom, next.bottom),
      };
    },
    { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity },
  );
  const targets = state.rooms
    .filter((room) => !movingIds.has(room.id))
    .map((room) => roomEdgesFromLayout(startLayouts[room.id] || room.layout));

  const nearestCorrection = (sourceValues, targetValues) => {
    let best = null;
    sourceValues.forEach((source) => {
      targetValues.forEach((target) => {
        const correction = target - source;
        const distance = Math.abs(correction);
        if (distance <= threshold && (!best || distance < best.distance)) {
          best = { correction, distance };
        }
      });
    });
    return best?.correction ?? null;
  };

  const correctionX = nearestCorrection(
    [movedEdges.left, movedEdges.right],
    targets.flatMap((edges) => [edges.left, edges.right]),
  );
  const correctionY = nearestCorrection(
    [movedEdges.top, movedEdges.bottom],
    targets.flatMap((edges) => [edges.top, edges.bottom]),
  );

  return {
    x: correctionX === null ? deltaX : deltaX + correctionX,
    y: correctionY === null ? deltaY : deltaY + correctionY,
    snappedX: correctionX !== null,
    snappedY: correctionY !== null,
  };
}

function clampLayout(room) {
  room.layout.x = Math.max(0, numberValue(room.layout.x));
  room.layout.y = Math.max(0, numberValue(room.layout.y));
  room.layout.width = Math.max(planMetrics.minRoomSize, numeric(room.layout.width) || planMetrics.minRoomSize);
  room.layout.depth = Math.max(planMetrics.minRoomSize, numeric(room.layout.depth) || planMetrics.minRoomSize);
  room.layout.wallThickness = Math.max(0.04, numeric(room.layout.wallThickness) || 0.12);
  syncRoomWallLengths(room, true);
}

function selectRoom(roomId) {
  const room = state.rooms.find((item) => item.id === roomId);
  if (!room) return;
  selectedRoomId = room.id;
  state.activeRoomId = room.id;
  activeBuilding().activeRoomId = room.id;
  mobileQuickOpen = false;
  if (!room.walls.some((wall) => wall.id === selectedWallId)) {
    selectedWallId = room.walls[0]?.id || null;
  }
}

function selectWall(wallId) {
  const room = findRoomForWall(wallId);
  if (!room) return;
  selectedRoomId = room.id;
  state.activeRoomId = room.id;
  activeBuilding().activeRoomId = room.id;
  selectedWallId = wallId;
}

function renderPlanOnly() {
  const layer = document.querySelector("[data-plan-layer]");
  if (layer) layer.innerHTML = planLayerHtml();
}

function updatePlanViewBox() {
  const svg = document.querySelector("[data-plan-svg]");
  if (!svg) return;
  const view = planViewport();
  const canvas = planCanvasSize(view);
  svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.width} ${view.height}`);
  svg.style.width = `${canvas.width}px`;
  svg.style.height = `${canvas.height}px`;
  const bg = svg.querySelector(".plan-bg");
  if (bg) {
    bg.setAttribute("x", view.x);
    bg.setAttribute("y", view.y);
    bg.setAttribute("width", view.width);
    bg.setAttribute("height", view.height);
  }
}

function renderModelPropertiesOnly() {
  const panel = document.querySelector("[data-model-properties]");
  const room = selectedRoom();
  const wall = selectedWall();
  if (panel) panel.innerHTML = modelPropertiesHtml(room, wall);
  renderMobileQuickOnly(room, wall);
}

function renderMobileQuickOnly(room = selectedRoom(), wall = selectedWall()) {
  const page = document.querySelector(".model-page");
  if (page) page.classList.toggle("quick-open", mobileQuickOpen);
  const quick = document.querySelector("[data-mobile-quick]");
  if (!quick) return;
  quick.classList.toggle("open", mobileQuickOpen);
  quick.innerHTML = mobileQuickOpen ? mobileQuickHtml(room, wall) : "";
}

function renderWallAreaSummaryOnly() {
  const target = document.querySelector("[data-wall-area-summary]");
  if (target) target.innerHTML = wallAreaSummaryRowsHtml();
}

function refreshModelFieldsOnly() {
  const room = selectedRoom();
  const wall = selectedWall();
  if (!room || !wall) return;
  setInputValue("layout-room-field", "x", formatNumber(room.layout.x));
  setInputValue("layout-room-field", "y", formatNumber(room.layout.y));
  setInputValue("layout-room-field", "width", formatNumber(room.layout.width));
  setInputValue("layout-room-field", "depth", formatNumber(room.layout.depth));
  setInputValue("layout-room-field", "wallThickness", formatNumber(room.layout.wallThickness));
  document.querySelectorAll("[data-layout-wall-length]").forEach((lengthInput) => {
    if (lengthInput !== document.activeElement) lengthInput.value = formatNumber(wallLengthForRoom(room, wall));
  });
}

function refreshOpeningProjectionFields(opening) {
  document.querySelectorAll(`[data-opening-id="${opening.id}"][data-opening-field="width"]`).forEach((input) => {
    if (input !== document.activeElement) input.value = opening.width ?? "";
  });
  document.querySelectorAll(`[data-opening-id="${opening.id}"][data-opening-field="height"]`).forEach((input) => {
    if (input !== document.activeElement) input.value = opening.height ?? "";
  });
}

function setInputValue(dataName, field, value) {
  document.querySelectorAll(`[data-${dataName}="${field}"]`).forEach((input) => {
    if (input !== document.activeElement) input.value = value;
  });
}

function refreshMetrics() {
  const project = calcProject();
  const room = activeRoom();
  const roomTotal = calcRoom(room);
  const roomCount = allRooms().length;

  setMetric("project-net", `${formatNumber(project.panelLength)}m`);
  setMetric("project-purchase", `${project.plywoodSheets}张`);
  setMetric("project-boards", `${project.trimSticks}根`);
  setMetric("project-rooms", `${state.buildings.length}栋/${roomCount}间`);
  setMetric("room-net", `${formatNumber(roomTotal.panelLength)}m`);
  setMetric("room-deduction", `${roomTotal.squareCount}个`);
  setMetric("room-purchase", `${roomTotal.plywoodSheets}张`);
  setMetric("room-boards", `${roomTotal.trimSticks}根`);

  room.walls.forEach((wall) => {
    const value = calcWall(wall, room);
    setWallMetric(wall.id, "gross", `${formatNumber(value.panelLength)}m`);
    setWallMetric(wall.id, "deduction", `${value.squareCount}个`);
    setWallMetric(wall.id, "boards", `${value.trimSticks}根`);
  });
  renderWallAreaSummaryOnly();
}

function setMetric(key, value) {
  const target = document.querySelector(`[data-metric="${key}"]`);
  if (target) target.textContent = value;
}

function setWallMetric(wallId, key, value) {
  const target = document.querySelector(`[data-wall-metric="${wallId}:${key}"]`);
  if (target) target.textContent = value;
}

function addRoom() {
  const room = newRoom(state.rooms.length + 1);
  state.rooms.push(room);
  state.activeRoomId = room.id;
  activeBuilding().activeRoomId = room.id;
  selectedRoomId = room.id;
  selectedWallId = room.walls[0]?.id || null;
  scheduleSave();
  render();
}

function addLayoutRoom(layout) {
  const room = newLayoutRoom(state.rooms.length + 1);
  if (layout) {
    room.layout = {
      ...room.layout,
      ...layout,
    };
    clampLayout(room);
  }
  state.rooms.push(room);
  selectRoom(room.id);
  selectedWallId = room.walls[0]?.id || null;
  scheduleSave();
  render();
}

function addBuilding() {
  const building = newBuilding(state.buildings.length + 1);
  state.buildings.push(building);
  setActiveBuilding(building.id);
  selectedWallId = selectedRoom()?.walls[0]?.id || null;
  scheduleSave();
  render();
}

function cloneBuilding(sourceBuildingId) {
  const source = state.buildings.find((building) => building.id === sourceBuildingId);
  if (!source) return;
  const building = cloneBuildingData(source, state.buildings.length + 1);
  state.buildings.push(building);
  setActiveBuilding(building.id);
  selectedWallId = selectedRoom()?.walls[0]?.id || null;
  buildingDialogOpen = false;
  scheduleSave();
  render();
}

function cloneBuildingData(source, index) {
  const roomIdMap = new Map();
  const wallIdMap = new Map();
  const openingIdMap = new Map();
  const rooms = source.rooms.map((room, roomIndex) => {
    const cloned = structuredCloneSafe(room);
    const newRoomId = makeId("room");
    roomIdMap.set(room.id, newRoomId);
    cloned.id = newRoomId;
    cloned.name = `${room.name || `房间 ${roomIndex + 1}`} 副本`;
    cloned.walls = cloned.walls.map((wall) => {
      const newWallId = makeId("wall");
      wallIdMap.set(wall.id, newWallId);
      return {
        ...wall,
        id: newWallId,
        openings: (wall.openings || []).map((opening) => {
          const newOpeningId = makeId("opening");
          openingIdMap.set(opening.id, newOpeningId);
          return { ...opening, id: newOpeningId, linkId: newOpeningId };
        }),
        photos: Array.isArray(wall.photos) ? wall.photos.map((photo) => ({ ...photo })) : [],
      };
    });
    return cloned;
  });
  return {
    id: makeId("building"),
    name: `${source.name || `房子 ${index}`} 副本`,
    notes: source.notes || "",
    rooms,
    activeRoomId: roomIdMap.get(source.activeRoomId) || rooms[0]?.id,
  };
}

function structuredCloneSafe(value) {
  if (typeof structuredClone === "function") {
    return structuredClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

function deleteBuilding() {
  if (state.buildings.length <= 1) return;
  if (!window.confirm("确定删除当前这栋房子及其所有房间吗？")) return;
  const currentId = state.activeBuildingId;
  state.buildings = state.buildings.filter((building) => building.id !== currentId);
  setActiveBuilding(state.buildings[0].id);
  selectedWallId = selectedRoom()?.walls[0]?.id || null;
  scheduleSave();
  render();
}

function deleteRoom(roomId) {
  if (state.rooms.length <= 1) return;
  if (!window.confirm("确定删除这个房间吗？")) return;
  state.rooms = state.rooms.filter((room) => room.id !== roomId);
  activeBuilding().rooms = state.rooms;
  if (state.activeRoomId === roomId || selectedRoomId === roomId) {
    state.activeRoomId = state.rooms[0].id;
    activeBuilding().activeRoomId = state.rooms[0].id;
    selectedRoomId = state.rooms[0].id;
    selectedWallId = state.rooms[0].walls[0]?.id || null;
  }
  scheduleSave();
  render();
}

function createOpening(type) {
  const defaults = openingDefaults(type);
  const id = makeId("opening");
  return {
    id,
    linkId: id,
    type,
    label: defaults.label || openingTypeLabel(type),
    offset: "0",
    width: defaults.width,
    height: defaults.height,
    sill: defaults.sill,
    count: 1,
    noPanel: true,
    shape: defaults.shape,
    templateImage: defaults.templateImage,
    archHeight: defaults.archHeight,
    bottomLength: defaults.bottomLength,
    rightSide: defaults.rightSide,
    arcLength: defaults.arcLength,
    leftSide: defaults.leftSide,
    frameWidth: defaults.frameWidth,
  };
}

function cloneOpeningForWall(opening, offset) {
  ensureOpeningTemplateImage(opening);
  return {
    ...structuredCloneSafe(opening),
    id: makeId("opening"),
    linkId: opening.linkId || opening.id,
    offset,
  };
}

function linkedOpeningGroup(opening) {
  const linkId = opening.linkId || opening.id;
  const group = [];
  state.rooms.forEach((room) => {
    room.walls.forEach((wall) => {
      wall.openings.forEach((candidate) => {
        if ((candidate.linkId || candidate.id) === linkId) {
          group.push({ room, wall, opening: candidate });
        }
      });
    });
  });
  return group;
}

function updateLinkedOpeningFields(opening, sourceWallId, changedField) {
  if (changedField === "offset") return;
  ensureOpeningTemplateImage(opening);
  linkedOpeningGroup(opening).forEach((item) => {
    if (item.opening.id === opening.id && item.wall.id === sourceWallId) return;
    const keepId = item.opening.id;
    const keepOffset = item.opening.offset;
    Object.assign(item.opening, structuredCloneSafe(opening), {
      id: keepId,
      linkId: opening.linkId || opening.id,
      offset: keepOffset,
    });
  });
}

function syncOpeningToSharedWalls(room, wall, opening) {
  const sourceIndex = wallIndex(room, wall.id);
  if (sourceIndex < 0) return false;
  let changed = false;
  ensureOpeningTemplateImage(opening);
  const sourceLinkId = opening.linkId || opening.id;
  if (opening.linkId !== sourceLinkId) {
    opening.linkId = sourceLinkId;
    changed = true;
  }
  sharedWallLinksFor(room, sourceIndex).forEach((link) => {
    const sourceSegment = wallSegment(room, sourceIndex);
    const openingStart = sourceSegment.start + numberValue(opening.offset, 0);
    const openingEnd = openingStart + numeric(opening.width);
    const overlapsSharedSegment = openingEnd > link.overlapStart + 0.02 && openingStart < link.overlapEnd - 0.02;
    if (!overlapsSharedSegment) {
      const beforeCount = link.wall.openings.length;
      link.wall.openings = link.wall.openings.filter((candidate) => (candidate.linkId || candidate.id) !== sourceLinkId);
      if (link.wall.openings.length !== beforeCount) changed = true;
      return;
    }
    const offset = mirroredOpeningOffset(opening, room, sourceIndex, link.room, link.wallIndex);
    const existing = link.wall.openings.find((candidate) => (candidate.linkId || candidate.id) === sourceLinkId);
    if (existing) {
      const before = JSON.stringify(existing);
      const existingId = existing.id;
      Object.assign(existing, structuredCloneSafe(opening), {
        id: existingId,
        linkId: sourceLinkId,
        offset,
      });
      if (before !== JSON.stringify(existing)) changed = true;
    } else {
      link.wall.openings.push(cloneOpeningForWall(opening, offset));
      changed = true;
    }
  });
  return changed;
}

function syncAllSharedOpenings() {
  const groups = new Map();
  state.rooms.forEach((room) => {
    room.walls.forEach((wall) => {
      wall.openings.forEach((opening) => {
        const linkId = opening.linkId || opening.id;
        if (!groups.has(linkId)) groups.set(linkId, []);
        groups.get(linkId).push({ room, wall, opening });
      });
    });
  });
  let changed = false;
  groups.forEach((items, linkId) => {
    const { room, wall, opening } = items.find((item) => item.opening.id === linkId) || items[0];
    if (syncOpeningToSharedWalls(room, wall, opening)) changed = true;
  });
  return changed;
}

function addOpening(wallId, type) {
  const wall = findWall(wallId);
  if (!wall) return;
  const room = findRoomForWall(wallId);
  const opening = createOpening(type);
  wall.openings.push(opening);
  if (room) syncOpeningToSharedWalls(room, wall, opening);
  scheduleSave();
  render();
}

function deleteOpening(wallId, openingId) {
  const wall = findWall(wallId);
  if (!wall) return;
  const opening = wall.openings.find((item) => item.id === openingId);
  const linkId = opening?.linkId || openingId;
  wall.openings = wall.openings.filter((opening) => opening.id !== openingId);
  state.rooms.forEach((room) => {
    room.walls.forEach((candidateWall) => {
      if (candidateWall.id !== wallId) {
        candidateWall.openings = candidateWall.openings.filter((candidate) => (candidate.linkId || candidate.id) !== linkId);
      }
    });
  });
  scheduleSave();
  render();
}

function deletePhoto(wallId, photoId, faceKey = "inside") {
  const wall = findWall(wallId);
  if (!wall) return;
  wall.faces = normalizeWallFaces(wall.faces, wall.photos);
  const face = ["inside", "outside"].includes(faceKey) ? faceKey : "inside";
  wall.faces[face].photos = wallFacePhotos(wall, face).filter((photo) => photo.id !== photoId);
  wall.photos = wall.faces.inside.photos;
  requestJson(`/api/photos/${encodeURIComponent(photoId)}`, { method: "DELETE" }).catch(console.error);
  scheduleSave();
  render();
}

function exportJson() {
  download(`${state.projectName || "wood-panel"}-backup.json`, JSON.stringify(projectForSave(), null, 2), "application/json");
}

function exportCsv() {
  const rows = [["房子", "房间", "墙面", "墙长m", "墙高m", "墙体类型", "合并长度m", "护墙板长度m", "护墙板面积㎡", "三合板张", "三合板余长m", "方格个", "未成格长度m", "木条用量m", "木条根", "木条余料m", "短余料m", "门窗", "备注"]];
  state.buildings.forEach((building) => {
    building.rooms.forEach((room) => {
      room.walls.forEach((wall) => {
        const value = calcWall(wall, room);
        const openings = wall.openings
          .map(openingExportText)
          .join("；");
        rows.push([
          building.name,
          room.name,
          wall.name,
          wall.length,
          wall.height,
          `${wallFaceRoleLabel[value.oppositeRole]} / 内${wallFaceNoPanel(wall, "inside", value.oppositeRole) ? "不铺" : `铺${formatNumber(value.insideAvailableLength)}m 最终${formatNumber(value.insideFinalLength)}m`} / 外${wallFaceNoPanel(wall, "outside", value.oppositeRole) ? "不铺" : `铺${formatNumber(value.outsideAvailableLength)}m 最终${formatNumber(value.outsideFinalLength)}m`}`,
          formatNumber(value.mergeLength),
          formatNumber(value.panelLength),
          formatNumber(value.net),
          value.plywoodSheets,
          formatNumber(value.plywoodRemainderLength),
          value.squareCount,
          formatNumber(value.gridUnusedLength),
          formatNumber(value.trimLength),
          value.trimSticks,
          formatNumber(value.trimRemainderLength),
          formatNumber(value.trimRemainderShortLength),
          openings,
          wall.notes || room.notes || building.notes || "",
        ]);
      });
    });
  });
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
  download(`${state.projectName || "wood-panel"}-护墙板用量表.csv`, `\ufeff${csv}`, "text/csv;charset=utf-8");
}

function exportExcel() {
  const sheets = areaSummaryWorkbookSheets();
  const blob = createXlsxWorkbook(sheets);
  downloadBlob(`${safeFilename(state.projectName || "wood-panel")}-护墙板材料汇总.xlsx`, blob);
}

function areaSummaryWorkbookSheets() {
  const project = calcProject();
  const rooms = allRooms();
  const buildingRows = state.buildings.map((building) => {
    const value = calcBuilding(building);
    return [
      building.name,
      building.rooms.length,
      roundNumber(value.panelLength),
      roundNumber(value.net),
      value.plywoodSheets,
      roundNumber(value.plywoodRemainderLength),
      value.squareCount,
      roundNumber(value.trimLength),
      value.trimSticks,
      roundNumber(value.trimRemainderLength),
      roundNumber(value.trimRemainderShortLength),
    ];
  });
  const roomRows = rooms.map(({ building, room }) => {
    const value = calcRoom(room);
    return [
      building.name,
      room.name,
      room.walls.length,
      roundNumber(value.panelLength),
      roundNumber(value.net),
      value.plywoodSheets,
      roundNumber(value.plywoodRemainderLength),
      value.squareCount,
      roundNumber(value.trimLength),
      value.trimSticks,
      roundNumber(value.trimRemainderLength),
      roundNumber(value.trimRemainderShortLength),
    ];
  });
  const wallRows = rooms.flatMap(({ building, room }) =>
    room.walls.map((wall, index) => {
      const value = calcWall(wall, room);
      const wallName = `${sideLabel[wallSides[index]] || index + 1}｜${wall.name}`;
      const wallRole = `${wallFaceRoleLabel[value.oppositeRole]} / 内${wallFaceNoPanel(wall, "inside", value.oppositeRole) ? "不铺" : `铺${formatNumber(value.insideAvailableLength)}m 最终${formatNumber(value.insideFinalLength)}m`} / 外${wallFaceNoPanel(wall, "outside", value.oppositeRole) ? "不铺" : `铺${formatNumber(value.outsideAvailableLength)}m 最终${formatNumber(value.outsideFinalLength)}m`}`;
      return [
        building.name,
        room.name,
        wallName,
        roundNumber(wallLengthForRoom(room, wall)),
        roundNumber(value.insideFinalLength),
        roundNumber(value.outsideFinalLength),
        roundNumber(value.panelLength),
        roundNumber(value.net),
        value.plywoodSheets,
        roundNumber(value.plywoodRemainderLength),
        value.squareCount,
        roundNumber(value.gridUnusedLength),
        roundNumber(value.trimLength),
        value.trimSticks,
        roundNumber(value.trimRemainderLength),
        roundNumber(value.trimRemainderShortLength),
        wallRole,
        roundNumber(value.mergeLength),
        wall.openings.map(openingExportText).join("；"),
        wall.notes || room.notes || building.notes || "",
      ];
    }),
  );

  return [
    {
      name: "全部汇总",
      rows: [
        ["项目", state.projectName || "木墙板量房与布局建模"],
        ["护墙板高度(m)", roundNumber(panelHeightMeters())],
        ["三合板规格(m)", `${materialSpec.plywood.height} × ${materialSpec.plywood.length}`],
        ["木条规格", `${formatNumber(materialSpec.trim.width * 100, 1)}cm × ${materialSpec.trim.length}m`],
        ["正方形边长(cm)", roundNumber(gridSquareSide() * 100, 2)],
        [],
        ["范围", "房子数", "房间数", "护墙板长度m", "护墙板面积㎡", "三合板张", "三合板余长m", "方格个", "木条用量m", "木条根", "木条余料m", "短余料m"],
        ["全部房子", state.buildings.length, rooms.length, roundNumber(project.panelLength), roundNumber(project.net), project.plywoodSheets, roundNumber(project.plywoodRemainderLength), project.squareCount, roundNumber(project.trimLength), project.trimSticks, roundNumber(project.trimRemainderLength), roundNumber(project.trimRemainderShortLength)],
      ],
    },
    {
      name: "房子汇总",
      rows: [["房子", "房间数", "护墙板长度m", "护墙板面积㎡", "三合板张", "三合板余长m", "方格个", "木条用量m", "木条根", "木条余料m", "短余料m"], ...buildingRows],
    },
    {
      name: "房间汇总",
      rows: [["房子", "房间", "墙面数", "护墙板长度m", "护墙板面积㎡", "三合板张", "三合板余长m", "方格个", "木条用量m", "木条根", "木条余料m", "短余料m"], ...roomRows],
    },
    {
      name: "墙面明细",
      rows: [["房子", "房间", "墙面", "墙长m", "内最终m", "外最终m", "护墙板长度m", "护墙板面积㎡", "三合板张", "三合板余长m", "方格个", "未成格长度m", "木条用量m", "木条根", "木条余料m", "短余料m", "墙体类型", "合并长度m", "门窗", "备注"], ...wallRows],
    },
  ];
}

function roundNumber(value, digits = 2) {
  const number = Number(value);
  return Number.isFinite(number) ? Number(number.toFixed(digits)) : 0;
}

function csvCell(value) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

function download(filename, content, type) {
  downloadBlob(filename, new Blob([content], { type }));
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  window.setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 0);
}

function safeFilename(value) {
  return String(value || "wood-panel").replace(/[\\/:*?"<>|]+/g, "-").trim() || "wood-panel";
}

function createXlsxWorkbook(sheets) {
  const files = {
    "[Content_Types].xml": xlsxContentTypesXml(sheets),
    "_rels/.rels": xlsxRootRelsXml(),
    "xl/workbook.xml": xlsxWorkbookXml(sheets),
    "xl/_rels/workbook.xml.rels": xlsxWorkbookRelsXml(sheets),
  };
  sheets.forEach((sheet, index) => {
    files[`xl/worksheets/sheet${index + 1}.xml`] = xlsxWorksheetXml(sheet.rows);
  });
  return createZipBlob(files, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
}

function xlsxContentTypesXml(sheets) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  ${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}
</Types>`;
}

function xlsxRootRelsXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;
}

function xlsxWorkbookXml(sheets) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${sheets.map((sheet, index) => `<sheet name="${xmlEscape(xlsxSheetName(sheet.name, index))}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}
  </sheets>
</workbook>`;
}

function xlsxWorkbookRelsXml(sheets) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}
</Relationships>`;
}

function xlsxWorksheetXml(rows) {
  const rowXml = rows
    .map((row, rowIndex) => `<row r="${rowIndex + 1}">${row.map((cell, columnIndex) => xlsxCellXml(cell, rowIndex + 1, columnIndex + 1)).join("")}</row>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>${rowXml}</sheetData>
</worksheet>`;
}

function xlsxCellXml(value, rowIndex, columnIndex) {
  const reference = `${xlsxColumnName(columnIndex)}${rowIndex}`;
  if (value === null || value === undefined || value === "") {
    return `<c r="${reference}"/>`;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return `<c r="${reference}"><v>${value}</v></c>`;
  }
  return `<c r="${reference}" t="inlineStr"><is><t>${xmlEscape(value)}</t></is></c>`;
}

function xlsxColumnName(index) {
  let name = "";
  let current = index;
  while (current > 0) {
    const remainder = (current - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    current = Math.floor((current - 1) / 26);
  }
  return name;
}

function xlsxSheetName(name, index) {
  const cleaned = String(name || `Sheet${index + 1}`).replace(/[\[\]:*?/\\]/g, " ").trim() || `Sheet${index + 1}`;
  return cleaned.slice(0, 31);
}

function xmlEscape(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function createZipBlob(files, type) {
  const encoder = new TextEncoder();
  const parts = [];
  const centralParts = [];
  let offset = 0;
  Object.entries(files).forEach(([name, content]) => {
    const nameBytes = encoder.encode(name);
    const data = content instanceof Uint8Array ? content : encoder.encode(content);
    const checksum = crc32(data);
    const localHeader = zipLocalHeader(nameBytes, data.length, checksum);
    parts.push(localHeader, data);
    centralParts.push(zipCentralHeader(nameBytes, data.length, checksum, offset));
    offset += localHeader.length + data.length;
  });
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = zipEndRecord(centralParts.length, centralSize, offset);
  return new Blob([...parts, ...centralParts, end], { type });
}

function zipLocalHeader(nameBytes, dataLength, checksum) {
  const header = new Uint8Array(30 + nameBytes.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 0x0800, true);
  view.setUint16(8, 0, true);
  view.setUint32(14, checksum, true);
  view.setUint32(18, dataLength, true);
  view.setUint32(22, dataLength, true);
  view.setUint16(26, nameBytes.length, true);
  header.set(nameBytes, 30);
  return header;
}

function zipCentralHeader(nameBytes, dataLength, checksum, offset) {
  const header = new Uint8Array(46 + nameBytes.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 20, true);
  view.setUint16(8, 0x0800, true);
  view.setUint16(10, 0, true);
  view.setUint32(16, checksum, true);
  view.setUint32(20, dataLength, true);
  view.setUint32(24, dataLength, true);
  view.setUint16(28, nameBytes.length, true);
  view.setUint32(42, offset, true);
  header.set(nameBytes, 46);
  return header;
}

function zipEndRecord(entryCount, centralSize, centralOffset) {
  const record = new Uint8Array(22);
  const view = new DataView(record.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, entryCount, true);
  view.setUint16(10, entryCount, true);
  view.setUint32(12, centralSize, true);
  view.setUint32(16, centralOffset, true);
  return record;
}

let crcTable = null;

function crc32(bytes) {
  if (!crcTable) {
    crcTable = Array.from({ length: 256 }, (_, index) => {
      let value = index;
      for (let bit = 0; bit < 8; bit += 1) {
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      }
      return value >>> 0;
    });
  }
  let crc = 0xffffffff;
  bytes.forEach((byte) => {
    crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  });
  return (crc ^ 0xffffffff) >>> 0;
}

async function importJson(file) {
  const payload = JSON.parse(await file.text());
  state = normalizeProject(payload);
  ensureSelection();
  syncAllSharedOpenings();
  scheduleSave();
  render();
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const url = URL.createObjectURL(file);
    image.onload = () => resolve({ image, url });
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("图片读取失败"));
    };
    image.src = url;
  });
}

async function compressImage(file) {
  if (!file.type.startsWith("image/") || file.type === "image/gif") {
    return file;
  }
  const { image, url } = await loadImage(file);
  const maxSide = 1800;
  const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0, width, height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.84));
  URL.revokeObjectURL(url);
  if (!blob) return file;
  const baseName = file.name.replace(/\.[^.]+$/, "") || "photo";
  return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
}

async function uploadPhotos(files) {
  const wall = findWall(pendingPhotoWallId);
  if (!wall || files.length === 0) return;
  const face = ["inside", "outside"].includes(pendingPhotoFace) ? pendingPhotoFace : "inside";
  wall.faces = normalizeWallFaces(wall.faces, wall.photos);
  setSyncState("上传中");
  for (const file of files) {
    const compressed = await compressImage(file);
    const body = new FormData();
    body.append("file", compressed);
    const photo = await requestJson("/api/photos", { method: "POST", body });
    wall.faces[face].photos.push(photo);
  }
  wall.photos = wall.faces.inside.photos;
  pendingPhotoWallId = null;
  pendingPhotoFace = "inside";
  scheduleSave();
  render();
}

function handlePlanPointerDown(event) {
  if (activePage !== "model") return false;
  const svg = event.target.closest("[data-plan-svg]");
  if (!svg) return false;

  const resizeHandle = event.target.closest("[data-resize-room-id]");
  const openingMarker = event.target.closest("[data-plan-opening-id]");
  const wallLine = event.target.closest("[data-plan-wall-id]");
  const roomNode = event.target.closest("[data-plan-room-id]");
  const point = svgPoint(svg, event);

  if (resizeHandle) {
    const room = state.rooms.find((item) => item.id === resizeHandle.dataset.resizeRoomId);
    if (!room) return true;
    selectRoom(room.id);
    planDrag = {
      type: "resize",
      pointerId: event.pointerId,
      svg,
      corner: resizeHandle.dataset.resizeCorner,
      startPoint: point,
      startLayout: { ...room.layout },
      startLayouts: snapshotRoomLayouts(),
      roomId: room.id,
    };
  } else if (openingMarker) {
    const room = state.rooms.find((item) => item.id === openingMarker.dataset.planRoomId);
    const wall = findWall(openingMarker.dataset.planWallId);
    const opening = findOpening(openingMarker.dataset.planWallId, openingMarker.dataset.planOpeningId);
    const wallIndexValue = Number(openingMarker.dataset.planWallIndex);
    if (!room || !wall || !opening || !Number.isInteger(wallIndexValue)) return true;
    selectWall(wall.id);
    mobileQuickOpen = true;
    planDrag = {
      type: "opening",
      pointerId: event.pointerId,
      svg,
      startPoint: point,
      roomId: room.id,
      wallId: wall.id,
      wallIndex: wallIndexValue,
      openingId: opening.id,
      startOffset: numberValue(opening.offset, 0),
    };
    renderPlanOnly();
    renderModelPropertiesOnly();
    requestModelRender();
  } else if (wallLine) {
    selectWall(wallLine.dataset.planWallId);
    mobileQuickOpen = true;
    planDrag = null;
    renderPlanOnly();
    renderModelPropertiesOnly();
    requestModelRender();
  } else if (roomNode) {
    const room = state.rooms.find((item) => item.id === roomNode.dataset.planRoomId);
    if (!room) return true;
    selectRoom(room.id);
    const roomIds = linkedRoomIds(room.id);
    planDrag = {
      type: "move",
      pointerId: event.pointerId,
      svg,
      startPoint: point,
      startLayout: { ...room.layout },
      startLayouts: Object.fromEntries(roomIds.map((id) => [id, { ...state.rooms.find((item) => item.id === id).layout }])),
      roomId: room.id,
      roomIds,
    };
    renderPlanOnly();
    renderModelPropertiesOnly();
  } else if (drawMode) {
    planDrag = {
      type: "draw",
      pointerId: event.pointerId,
      svg,
      startPoint: point,
      preview: { x: point.x, y: point.y, width: 0, depth: 0 },
    };
    renderPlanOnly();
  }

  if (planDrag) {
    event.preventDefault();
    svg.setPointerCapture?.(event.pointerId);
  }
  return true;
}

function handlePlanPointerMove(event) {
  if (!planDrag || planDrag.pointerId !== event.pointerId) return false;
  const point = svgPoint(planDrag.svg, event);
  if (planDrag.type === "opening") {
    const room = state.rooms.find((item) => item.id === planDrag.roomId);
    const wall = findWall(planDrag.wallId);
    const opening = findOpening(planDrag.wallId, planDrag.openingId);
    if (room && wall && opening) {
      const wallIndexValue = planDrag.wallIndex;
      const axisDelta = wallIndexValue === 0 || wallIndexValue === 2 ? point.x - planDrag.startPoint.x : point.y - planDrag.startPoint.y;
      const openingWidth = numeric(opening.width);
      const wallLength = wallLengthForRoom(room, wall);
      opening.offset = formatNumber(clampNumber(snapValue(planDrag.startOffset + axisDelta), 0, Math.max(0, wallLength - openingWidth)), 3);
      syncOpeningToSharedWalls(room, wall, opening);
      renderPlanOnly();
      renderModelPropertiesOnly();
      requestModelRender();
    }
    event.preventDefault();
    return true;
  }
  if (planDrag.type === "move") {
    const primaryStart = planDrag.startLayouts?.[planDrag.roomId] || planDrag.startLayout;
    const rawDeltaX = Math.max(0, primaryStart.x + point.x - planDrag.startPoint.x) - primaryStart.x;
    const rawDeltaY = Math.max(0, primaryStart.y + point.y - planDrag.startPoint.y) - primaryStart.y;
    const edgeSnap = snapMoveDeltaToRoomEdges(planDrag.startLayouts || { [planDrag.roomId]: primaryStart }, planDrag.roomIds || [planDrag.roomId], rawDeltaX, rawDeltaY);
    let deltaX = edgeSnap.snappedX ? edgeSnap.x : snapValue(primaryStart.x + rawDeltaX) - primaryStart.x;
    let deltaY = edgeSnap.snappedY ? edgeSnap.y : snapValue(primaryStart.y + rawDeltaY) - primaryStart.y;
    const constrained = constrainGroupDelta(planDrag.startLayouts || { [planDrag.roomId]: primaryStart }, deltaX, deltaY);
    deltaX = constrained.x;
    deltaY = constrained.y;
    (planDrag.roomIds || [planDrag.roomId]).forEach((roomId) => {
      const room = state.rooms.find((item) => item.id === roomId);
      const startLayout = planDrag.startLayouts?.[roomId] || planDrag.startLayout;
      if (!room || !startLayout) return;
      room.layout.x = startLayout.x + deltaX;
      room.layout.y = startLayout.y + deltaY;
      clampLayout(room);
    });
    if (planDrag.roomIds?.length) {
      renderPlanOnly();
      refreshModelFieldsOnly();
      requestModelRender();
    }
  }

  if (planDrag.type === "resize") {
    const room = state.rooms.find((item) => item.id === planDrag.roomId);
    if (room) {
      const dx = point.x - planDrag.startPoint.x;
      const dy = point.y - planDrag.startPoint.y;
      const next = resizeLayout(planDrag.startLayout, planDrag.corner, dx, dy);
      room.layout = {
        ...room.layout,
        ...next,
      };
      clampLayout(room);
      const propagated = resizePropagationDeltas(planDrag.startLayouts || { [room.id]: planDrag.startLayout }, room.id, room.layout);
      Object.entries(propagated).forEach(([roomId, delta]) => {
        const targetRoom = state.rooms.find((item) => item.id === roomId);
        const startLayout = planDrag.startLayouts?.[roomId];
        if (!targetRoom || !startLayout) return;
        targetRoom.layout.x = startLayout.x + (delta.x || 0);
        targetRoom.layout.y = startLayout.y + (delta.y || 0);
        clampLayout(targetRoom);
      });
      renderPlanOnly();
      refreshModelFieldsOnly();
      requestModelRender();
    }
  }

  if (planDrag.type === "draw") {
    const x1 = snapValue(Math.max(0, planDrag.startPoint.x));
    const y1 = snapValue(Math.max(0, planDrag.startPoint.y));
    const x2 = snapValue(Math.max(0, point.x));
    const y2 = snapValue(Math.max(0, point.y));
    planDrag.preview = {
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      width: Math.abs(x2 - x1),
      depth: Math.abs(y2 - y1),
    };
    renderPlanOnly();
  }
  event.preventDefault();
  return true;
}

function resizeLayout(start, corner, dx, dy) {
  const minSize = planMetrics.minRoomSize;
  let x = start.x;
  let y = start.y;
  let width = start.width;
  let depth = start.depth;

  if (corner.includes("e")) width = start.width + dx;
  if (corner.includes("s")) depth = start.depth + dy;
  if (corner.includes("w")) {
    x = start.x + dx;
    width = start.width - dx;
  }
  if (corner.includes("n")) {
    y = start.y + dy;
    depth = start.depth - dy;
  }

  if (width < minSize) {
    if (corner.includes("w")) x = start.x + start.width - minSize;
    width = minSize;
  }
  if (depth < minSize) {
    if (corner.includes("n")) y = start.y + start.depth - minSize;
    depth = minSize;
  }

  return {
    x: snapValue(Math.max(0, x)),
    y: snapValue(Math.max(0, y)),
    width: snapValue(width),
    depth: snapValue(depth),
  };
}

function resizePropagationDeltas(startLayouts, roomId, nextLayout, tolerance = 0.08) {
  if (!sharedWallLink) return {};
  const base = startLayouts[roomId];
  if (!base) return {};
  const before = roomEdgesFromLayout(base);
  const after = roomEdgesFromLayout(nextLayout);
  const edges = [
    { side: "left", axis: "x", delta: after.left - before.left },
    { side: "right", axis: "x", delta: after.right - before.right },
    { side: "top", axis: "y", delta: after.top - before.top },
    { side: "bottom", axis: "y", delta: after.bottom - before.bottom },
  ].filter((edge) => Math.abs(edge.delta) > 0.0001);
  if (!edges.length) return {};

  const deltas = {};
  const queue = edges.map((edge) => ({ sourceId: roomId, ...edge }));
  const seen = new Set();

  while (queue.length) {
    const edge = queue.shift();
    const key = `${edge.sourceId}:${edge.side}:${edge.delta}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const sourceLayout = startLayouts[edge.sourceId];
    if (!sourceLayout) continue;
    const sourceEdges = roomEdgesFromLayout(sourceLayout);

    state.rooms.forEach((room) => {
      if (room.id === edge.sourceId || room.id === roomId) return;
      const targetLayout = startLayouts[room.id];
      if (!targetLayout) return;
      const targetEdges = roomEdgesFromLayout(targetLayout);
      if (!isAttachedOnResizeEdge(sourceEdges, targetEdges, edge, tolerance)) return;

      const currentDelta = deltas[room.id] || { x: 0, y: 0 };
      const nextDelta = { ...currentDelta, [edge.axis]: edge.delta };
      const changed = Math.abs(nextDelta.x - currentDelta.x) > 0.0001 || Math.abs(nextDelta.y - currentDelta.y) > 0.0001;
      deltas[room.id] = nextDelta;
      if (changed) {
        queue.push({ sourceId: room.id, side: edge.side, axis: edge.axis, delta: edge.delta });
      }
    });
  }

  return deltas;
}

function isAttachedOnResizeEdge(sourceEdges, targetEdges, edge, tolerance) {
  if (edge.side === "right") {
    return Math.abs(sourceEdges.right - targetEdges.left) <= tolerance && overlapLength(sourceEdges.top, sourceEdges.bottom, targetEdges.top, targetEdges.bottom) > tolerance;
  }
  if (edge.side === "left") {
    return Math.abs(sourceEdges.left - targetEdges.right) <= tolerance && overlapLength(sourceEdges.top, sourceEdges.bottom, targetEdges.top, targetEdges.bottom) > tolerance;
  }
  if (edge.side === "bottom") {
    return Math.abs(sourceEdges.bottom - targetEdges.top) <= tolerance && overlapLength(sourceEdges.left, sourceEdges.right, targetEdges.left, targetEdges.right) > tolerance;
  }
  if (edge.side === "top") {
    return Math.abs(sourceEdges.top - targetEdges.bottom) <= tolerance && overlapLength(sourceEdges.left, sourceEdges.right, targetEdges.left, targetEdges.right) > tolerance;
  }
  return false;
}

function constrainGroupDelta(startLayouts, deltaX, deltaY) {
  let nextDeltaX = deltaX;
  let nextDeltaY = deltaY;
  Object.values(startLayouts).forEach((layout) => {
    if (layout.x + nextDeltaX < 0) {
      nextDeltaX = -layout.x;
    }
    if (layout.y + nextDeltaY < 0) {
      nextDeltaY = -layout.y;
    }
  });
  return { x: nextDeltaX, y: nextDeltaY };
}

function finishPlanDrag(event) {
  if (!planDrag || planDrag.pointerId !== event.pointerId) return false;
  planDrag.svg.releasePointerCapture?.(event.pointerId);
  if (planDrag.type === "draw" && planDrag.preview?.width >= planMetrics.minRoomSize && planDrag.preview?.depth >= planMetrics.minRoomSize) {
    const layout = {
      x: planDrag.preview.x,
      y: planDrag.preview.y,
      width: planDrag.preview.width,
      depth: planDrag.preview.depth,
      wallThickness: 0.12,
    };
    planDrag = null;
    drawMode = false;
    addLayoutRoom(layout);
    return true;
  }
  if (planDrag.type === "move" || planDrag.type === "resize" || planDrag.type === "opening") {
    scheduleSave();
  }
  planDrag = null;
  renderPlanOnly();
  updatePlanViewBox();
  return true;
}

async function ensureThree() {
  if (!threeModulePromise) {
    threeModulePromise = import(THREE_MODULE_URL);
  }
  const module = await threeModulePromise;
  THREE = module;
  return module;
}

async function mountModelScene() {
  const canvas = document.querySelector("[data-model-canvas]");
  const viewport = document.querySelector("[data-model-viewport]");
  if (!canvas || !viewport) return;
  await ensureThree();
  if (!modelScene || modelScene.canvas !== canvas) {
    stopModelScene();
    modelScene = createModelScene(canvas, viewport);
  }
  rebuildModelScene();
  startModelAnimation();
}

function createModelScene(canvas, viewport) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setClearColor(0xf4f6f8, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x9aa6a2, 2.1));
  const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
  keyLight.position.set(5, 8, 4);
  scene.add(keyLight);

  const model = {
    canvas,
    viewport,
    renderer,
    scene,
    camera,
    group: null,
    textureCache: new Map(),
    animationFrame: null,
    orbit: {
      yaw: -0.72,
      pitch: 0.72,
      distance: 10,
      target: new THREE.Vector3(0, 1.3, 0),
      userMoved: false,
    },
    resizeObserver: null,
  };

  model.resizeObserver = new ResizeObserver(() => {
    resizeModelRenderer(model);
    renderModelFrame();
  });
  model.resizeObserver.observe(viewport);

  canvas.addEventListener("pointerdown", startModelOrbit);
  canvas.addEventListener("pointermove", moveModelOrbit);
  canvas.addEventListener("pointerup", finishModelOrbit);
  canvas.addEventListener("pointercancel", finishModelOrbit);
  canvas.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      model.orbit.distance = Math.max(3, Math.min(40, model.orbit.distance + Math.sign(event.deltaY) * 0.8));
      model.orbit.userMoved = true;
      updateModelCamera();
      renderModelFrame();
    },
    { passive: false },
  );

  resizeModelRenderer(model);
  return model;
}

function stopModelScene() {
  if (!modelScene) return;
  if (modelScene.animationFrame) {
    cancelAnimationFrame(modelScene.animationFrame);
  }
  modelScene.resizeObserver?.disconnect();
  modelScene.renderer?.dispose();
  modelScene.textureCache?.forEach((texture) => texture.dispose());
  modelScene = null;
}

function startModelAnimation() {
  if (!modelScene || modelScene.animationFrame) return;
  const tick = () => {
    if (!modelScene || activePage !== "model") {
      return;
    }
    renderModelFrame();
    modelScene.animationFrame = requestAnimationFrame(tick);
  };
  modelScene.animationFrame = requestAnimationFrame(tick);
}

function requestModelRender() {
  if (!modelScene || activePage !== "model") return;
  rebuildModelScene();
  renderModelFrame();
}

function resizeModelRenderer(model = modelScene) {
  if (!model) return;
  const rect = model.viewport.getBoundingClientRect();
  const width = Math.max(1, Math.floor(rect.width));
  const height = Math.max(1, Math.floor(rect.height));
  if (model.canvas.width !== width || model.canvas.height !== height) {
    model.renderer.setSize(width, height, false);
  }
  model.camera.aspect = width / height;
  model.camera.updateProjectionMatrix();
}

function rebuildModelScene() {
  if (!modelScene || !THREE) return;
  if (modelScene.group) {
    modelScene.scene.remove(modelScene.group);
    disposeGroup(modelScene.group);
  }

  const group = new THREE.Group();
  const bounds = layoutBounds();
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.depth / 2;
  state.rooms.forEach((room) => addRoomModel(group, room, centerX, centerY));

  const grid = new THREE.GridHelper(Math.max(8, Math.ceil(Math.max(bounds.width, bounds.depth)) + 2), Math.max(8, Math.ceil(Math.max(bounds.width, bounds.depth)) + 2), 0x94a3a0, 0xd1d9d6);
  grid.position.y = -0.01;
  group.add(grid);

  modelScene.group = group;
  modelScene.scene.add(group);

  if (!modelScene.orbit.userMoved) {
    modelScene.orbit.target.set(0, 1.35, 0);
    modelScene.orbit.distance = Math.max(6, Math.max(bounds.width, bounds.depth) * 1.4 + 4);
  }
  updateModelCamera();
}

function disposeGroup(group) {
  group.traverse((item) => {
    if (item.geometry) item.geometry.dispose();
    if (item.material) {
      if (Array.isArray(item.material)) {
        item.material.forEach((material) => material.dispose());
      } else {
        item.material.dispose();
      }
    }
  });
}

function layoutBounds() {
  const minX = Math.min(...state.rooms.map((room) => room.layout.x));
  const minY = Math.min(...state.rooms.map((room) => room.layout.y));
  const maxX = Math.max(...state.rooms.map((room) => room.layout.x + room.layout.width));
  const maxY = Math.max(...state.rooms.map((room) => room.layout.y + room.layout.depth));
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    depth: Math.max(1, maxY - minY),
  };
}

function addRoomModel(group, room, centerX, centerY) {
  const layout = room.layout;
  const x = layout.x - centerX;
  const z = layout.y - centerY;
  const width = numeric(layout.width) || 3.6;
  const depth = numeric(layout.depth) || 3;
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(width, depth),
    new THREE.MeshStandardMaterial({
      color: room.id === selectedRoomId ? 0xe8f3ef : 0xebedf0,
      roughness: 0.88,
      metalness: 0,
      side: THREE.DoubleSide,
    }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(x + width / 2, 0, z + depth / 2);
  group.add(floor);

  const wallData = [
    { index: 0, length: width, px: x + width / 2, pz: z, rotY: 0, reverseOpeningOffset: false, insideZ: 0.006 },
    { index: 1, length: depth, px: x + width, pz: z + depth / 2, rotY: Math.PI / 2, reverseOpeningOffset: true, insideZ: -0.006 },
    { index: 2, length: width, px: x + width / 2, pz: z + depth, rotY: Math.PI, reverseOpeningOffset: true, insideZ: 0.006 },
    { index: 3, length: depth, px: x, pz: z + depth / 2, rotY: -Math.PI / 2, reverseOpeningOffset: false, insideZ: -0.006 },
  ];

  wallData.forEach((data) => {
    const wall = room.walls[data.index];
    const height = numeric(wall.height) || 2.8;
    const geometry = new THREE.PlaneGeometry(data.length, height);
    const panelLengths = effectiveWallPanelLength(wall, room, data.index);
    const wallGroup = new THREE.Group();
    wallGroup.position.set(data.px, height / 2, data.pz);
    wallGroup.rotation.y = data.rotY;
    [
      { face: "inside", z: data.insideZ },
      { face: "outside", z: -data.insideZ },
    ].forEach((side) => {
      const mesh = new THREE.Mesh(geometry, wallMaterial(wall, data.index, side.face));
      mesh.position.z = side.z;
      mesh.rotation.y = side.z < 0 ? Math.PI : 0;
      mesh.userData.wallId = wall.id;
      wallGroup.add(mesh);
      const facePanelActive = side.face === "inside" ? panelLengths.insideLength > 0 : panelLengths.outsideLength > 0;
      if (facePanelActive) {
        const panelEdge = new THREE.LineSegments(
          new THREE.EdgesGeometry(geometry),
          new THREE.LineBasicMaterial({
            color: 0x8b5a2b,
            transparent: true,
            opacity: 0.95,
            depthWrite: false,
            depthTest: true,
          }),
        );
        panelEdge.position.z = side.z * 1.8;
        panelEdge.rotation.copy(mesh.rotation);
        panelEdge.renderOrder = 8;
        wallGroup.add(panelEdge);
      }
    });

    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(geometry),
      new THREE.LineBasicMaterial({
        color: wall.id === selectedWallId ? 0xe06d2f : 0x596761,
        linewidth: 1,
      }),
    );
    wallGroup.add(edge);
    group.add(wallGroup);

    addOpeningMarkers3D(group, wall, data, height);
  });
}

function addOpeningMarkers3D(group, wall, data, wallHeight) {
  if (!wall?.openings?.length) return;
  wall.openings.forEach((opening) => {
    const openingWidth = Math.min(numeric(opening.width), data.length);
    const openingHeight = Math.min(numeric(opening.height), wallHeight);
    if (!openingWidth || !openingHeight) return;
    const offset = clampNumber(numberValue(opening.offset, 0), 0, Math.max(0, data.length - openingWidth));
    const localOffset = data.reverseOpeningOffset ? data.length - offset - openingWidth : offset;
    const sill = clampNumber(numberValue(opening.sill, 0), 0, Math.max(0, wallHeight - openingHeight));
    const markerGroup = new THREE.Group();
    markerGroup.position.set(data.px, wallHeight / 2, data.pz);
    markerGroup.rotation.y = data.rotY;

    const geometry = new THREE.PlaneGeometry(openingWidth, openingHeight);
    const material = openingMarkerMaterial(opening);
    const edgeGeometry = new THREE.EdgesGeometry(geometry);
    const edgeMaterial = new THREE.LineBasicMaterial({
      color: isOpeningNoPanel(opening) ? 0x17201c : 0x8a9692,
      transparent: true,
      opacity: isOpeningNoPanel(opening) ? 0.9 : 0.36,
      depthWrite: false,
      depthTest: true,
    });
    const markerX = -data.length / 2 + localOffset + openingWidth / 2;
    const markerY = sill + openingHeight / 2 - wallHeight / 2;

    [
      { z: 0.018, rotationY: 0 },
      { z: -0.018, rotationY: Math.PI },
    ].forEach((side) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(markerX, markerY, side.z);
      mesh.rotation.y = side.rotationY;
      mesh.renderOrder = 20;
      markerGroup.add(mesh);

      const edge = new THREE.LineSegments(edgeGeometry, edgeMaterial);
      edge.position.copy(mesh.position);
      edge.rotation.copy(mesh.rotation);
      edge.renderOrder = 21;
      markerGroup.add(edge);
    });
    group.add(markerGroup);
  });
}

function openingMarkerColor(opening) {
  if (opening.type === "door") return 0x2459b8;
  if (opening.type === "window") return 0x1f7a5c;
  return 0xa16207;
}

function openingMarkerMaterial(opening) {
  ensureOpeningTemplateImage(opening);
  const materialConfig = {
    color: openingMarkerColor(opening),
    transparent: true,
    opacity: isOpeningNoPanel(opening) ? 0.84 : 0.28,
    roughness: 0.72,
    metalness: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
    depthTest: true,
    polygonOffset: true,
    polygonOffsetFactor: -8,
    polygonOffsetUnits: -8,
  };
  if (opening.templateImage) {
    materialConfig.map = getTexture(opening.templateImage);
    materialConfig.color = 0xffffff;
  }
  return new THREE.MeshStandardMaterial(materialConfig);
}

function wallMaterial(wall, index, faceKey = "inside") {
  const photo = firstWallFacePhoto(wall, faceKey);
  if (photo?.url) {
    const texture = getTexture(photo.url);
    return new THREE.MeshStandardMaterial({
      map: texture,
      color: 0xffffff,
      roughness: 0.72,
      metalness: 0,
      side: THREE.DoubleSide,
      emissive: wall.id === selectedWallId ? 0x1a0b02 : 0x000000,
      emissiveIntensity: wall.id === selectedWallId ? 0.12 : 0,
    });
  }
  const colors = [0xdfe8e5, 0xe8e2d7, 0xdfe6f3, 0xeadfe2];
  const outsideColors = [0xcfd9d6, 0xd8d1c5, 0xd2dae8, 0xdbcfd3];
  return new THREE.MeshStandardMaterial({
    color: (faceKey === "outside" ? outsideColors : colors)[index % colors.length],
    roughness: 0.82,
    metalness: 0,
    side: THREE.DoubleSide,
    emissive: wall.id === selectedWallId ? 0x2a1608 : 0x000000,
    emissiveIntensity: wall.id === selectedWallId ? 0.18 : 0,
  });
}

function getTexture(url) {
  if (modelScene.textureCache.has(url)) {
    return modelScene.textureCache.get(url);
  }
  const texture = new THREE.TextureLoader().load(url, () => renderModelFrame());
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(8, modelScene.renderer.capabilities.getMaxAnisotropy());
  modelScene.textureCache.set(url, texture);
  return texture;
}

function updateModelCamera() {
  if (!modelScene) return;
  const orbit = modelScene.orbit;
  const horizontal = Math.cos(orbit.pitch) * orbit.distance;
  const y = Math.sin(orbit.pitch) * orbit.distance;
  modelScene.camera.position.set(
    orbit.target.x + Math.sin(orbit.yaw) * horizontal,
    orbit.target.y + y,
    orbit.target.z + Math.cos(orbit.yaw) * horizontal,
  );
  modelScene.camera.lookAt(orbit.target);
}

function renderModelFrame() {
  if (!modelScene) return;
  resizeModelRenderer();
  modelScene.renderer.render(modelScene.scene, modelScene.camera);
}

function startModelOrbit(event) {
  if (!modelScene) return;
  modelOrbitDrag = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    yaw: modelScene.orbit.yaw,
    pitch: modelScene.orbit.pitch,
  };
  modelScene.canvas.setPointerCapture?.(event.pointerId);
}

function moveModelOrbit(event) {
  if (!modelScene || !modelOrbitDrag || modelOrbitDrag.pointerId !== event.pointerId) return;
  const dx = event.clientX - modelOrbitDrag.startX;
  const dy = event.clientY - modelOrbitDrag.startY;
  modelScene.orbit.yaw = modelOrbitDrag.yaw - dx * 0.008;
  modelScene.orbit.pitch = Math.max(0.18, Math.min(1.18, modelOrbitDrag.pitch - dy * 0.006));
  modelScene.orbit.userMoved = true;
  updateModelCamera();
  renderModelFrame();
}

function finishModelOrbit(event) {
  if (!modelScene || !modelOrbitDrag || modelOrbitDrag.pointerId !== event.pointerId) return;
  modelScene.canvas.releasePointerCapture?.(event.pointerId);
  modelOrbitDrag = null;
}

function resetModelCamera() {
  if (!modelScene) return;
  modelScene.orbit.yaw = -0.72;
  modelScene.orbit.pitch = 0.72;
  modelScene.orbit.userMoved = false;
  rebuildModelScene();
  renderModelFrame();
}

function updateWallLayoutFromRecord(room, wall, value) {
  if (!room || !wall) return;
  const parsed = numeric(value);
  if (!parsed) return;
  const index = wallIndex(room, wall.id);
  if (index === 0 || index === 2) room.layout.width = parsed;
  if (index === 1 || index === 3) room.layout.depth = parsed;
}

appEl.addEventListener("pointerdown", (event) => {
  if (handlePlanPointerDown(event)) return;
  const stage = event.target.closest(".room-stage");
  if (!stage || event.target.closest("button, input, textarea, select")) return;
  const room = activeRoom();
  previewDrag = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startYaw: Number(room.previewYaw) || 0,
    stage,
    moved: false,
  };
  stage.classList.add("dragging");
  stage.setPointerCapture?.(event.pointerId);
});

appEl.addEventListener("pointermove", (event) => {
  if (handlePlanPointerMove(event)) return;
  if (!previewDrag || previewDrag.pointerId !== event.pointerId) return;
  const deltaX = event.clientX - previewDrag.startX;
  if (Math.abs(deltaX) > 2) {
    previewDrag.moved = true;
    event.preventDefault();
  }
  const room = activeRoom();
  room.previewYaw = Math.round((previewDrag.startYaw + deltaX * 0.45) * 10) / 10;
  const box = previewDrag.stage.querySelector(".room-box");
  if (box) box.style.setProperty("--room-yaw", `${room.previewYaw}deg`);
});

function finishPreviewDrag(event) {
  if (finishPlanDrag(event)) return;
  if (!previewDrag || previewDrag.pointerId !== event.pointerId) return;
  previewDrag.stage.releasePointerCapture?.(event.pointerId);
  previewDrag.stage.classList.remove("dragging");
  if (previewDrag.moved) {
    scheduleSave();
  }
  previewDrag = null;
}

appEl.addEventListener("pointerup", finishPreviewDrag);
appEl.addEventListener("pointercancel", finishPreviewDrag);

appEl.addEventListener("click", (event) => {
  const backdrop = event.target.closest(".modal-backdrop");
  if (backdrop && !event.target.closest("[data-modal-card]")) {
    buildingDialogOpen = false;
    render();
    return;
  }
  const button = event.target.closest("button");
  if (!button || !state) return;

  const action = button.dataset.action;
  if (action === "close-building-dialog") {
    buildingDialogOpen = false;
    render();
    return;
  }
  if (action === "create-building-empty") {
    buildingDialogOpen = false;
    addBuilding();
    return;
  }
  if (action === "clone-building") {
    cloneBuilding(button.dataset.sourceBuildingId);
    return;
  }
  if (action === "switch-page") {
    activePage = button.dataset.page || "model";
    window.localStorage.setItem("woodPanelActivePage", activePage);
    drawMode = false;
    mobileQuickOpen = false;
    render();
  }
  if (action === "mobile-quick-close") {
    mobileQuickOpen = false;
    renderMobileQuickOnly();
    return;
  }
  if (action === "add-room") addRoom();
  if (action === "layout-add-room") addLayoutRoom();
  if (action === "add-building") {
    buildingDialogOpen = true;
    render();
  }
  if (action === "delete-building") deleteBuilding();
  if (action === "layout-toggle-draw") {
    drawMode = !drawMode;
    render();
  }
  if (action === "plan-zoom") {
    planZoom = Math.max(0.8, Math.min(2.2, planZoom + Number(button.dataset.delta || 0)));
    window.localStorage.setItem("woodPanelPlanZoom", String(planZoom));
    render();
  }
  if (action === "plan-fit") {
    planZoom = 1.25;
    window.localStorage.setItem("woodPanelPlanZoom", String(planZoom));
    render();
  }
  if (action === "layout-delete-room") deleteRoom(selectedRoomId);
  if (action === "delete-room") deleteRoom(button.dataset.roomId);
  if (action === "select-building") {
    setActiveBuilding(button.dataset.buildingId);
    scheduleSave();
    render();
  }
  if (action === "select-room") {
    state.activeRoomId = button.dataset.roomId;
    activeBuilding().activeRoomId = state.activeRoomId;
    selectedRoomId = button.dataset.roomId;
    mobileQuickOpen = false;
    ensureSelection();
    scheduleSave();
    render();
    centerPlanScroll();
  }
  if (action === "rotate-preview") {
    const room = activeRoom();
    room.previewYaw = (Number(room.previewYaw) || 0) + Number(button.dataset.delta || 0);
    scheduleSave();
    render();
  }
  if (action === "reset-preview") {
    activeRoom().previewYaw = -28;
    scheduleSave();
    render();
  }
  if (action === "model-reset") resetModelCamera();
  if (action === "model-zoom" && modelScene) {
    modelScene.orbit.distance = Math.max(3, Math.min(40, modelScene.orbit.distance + Number(button.dataset.delta || 0)));
    modelScene.orbit.userMoved = true;
    updateModelCamera();
    renderModelFrame();
  }
  if (action === "add-opening") addOpening(button.dataset.wallId, button.dataset.type);
  if (action === "delete-opening") deleteOpening(button.dataset.wallId, button.dataset.openingId);
  if (action === "split-merged-wall") splitMergedWall(button.dataset.wallId);
  if (action === "choose-photo") {
    pendingPhotoWallId = button.dataset.wallId;
    pendingPhotoFace = button.dataset.wallFace || "inside";
    photoInput.value = "";
    photoInput.click();
  }
  if (action === "delete-photo") deletePhoto(button.dataset.wallId, button.dataset.photoId, button.dataset.wallFace);
  if (action === "export-json") exportJson();
  if (action === "export-excel") exportExcel();
  if (action === "export-csv") exportCsv();
  if (action === "import-json") importInput.click();
});

appEl.addEventListener("change", (event) => {
  const target = event.target;
  if (!state) return;
  if (target.matches("[data-layout-wall-select]")) {
    selectWall(target.value);
    renderPlanOnly();
    renderModelPropertiesOnly();
    requestModelRender();
  }
  if (target.matches("[data-mobile-building-select]")) {
    setActiveBuilding(target.value);
    scheduleSave();
    render();
  }
  if (target.matches("[data-action='layout-toggle-snap']")) {
    layoutSnap = target.checked;
    window.localStorage.setItem("woodPanelLayoutSnap", String(layoutSnap));
  }
  if (target.matches("[data-action='layout-toggle-shared']")) {
    sharedWallLink = target.checked;
    window.localStorage.setItem("woodPanelSharedWallLink", String(sharedWallLink));
    renderPlanOnly();
  }
  if (target.matches("[data-wall-face-role]")) {
    const wall = findWall(target.dataset.wallId);
    if (wall) {
      setWallFaceRole(wall, target.dataset.wallFaceRole, target.value);
      refreshMetrics();
      renderModelPropertiesOnly();
      scheduleSave();
    }
  }
  if (target.matches("[data-wall-face-check]")) {
    const wall = findWall(target.dataset.wallId);
    if (wall) {
      wall.faces = normalizeWallFaces(wall.faces);
      wall.faces[target.dataset.wallFace].noPanel = target.checked;
      refreshMetrics();
      scheduleSave();
    }
  }
  if (target.matches("[data-opening-check]")) {
    const wall = findWall(target.dataset.wallId);
    const room = findRoomForWall(target.dataset.wallId);
    const opening = wall?.openings.find((item) => item.id === target.dataset.openingId);
    if (opening) {
      opening[target.dataset.openingCheck] = target.checked;
      updateLinkedOpeningFields(opening, wall.id, target.dataset.openingCheck);
      if (room) syncOpeningToSharedWalls(room, wall, opening);
      renderPlanOnly();
      requestModelRender();
      refreshMetrics();
      scheduleSave();
    }
  }
});

appEl.addEventListener("input", (event) => {
  const input = event.target;
  if (!state || !(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) return;

  if (input.dataset.projectField) {
    state[input.dataset.projectField] = input.value;
    if (input.dataset.projectField === "projectName") {
      const title = document.querySelector("[data-project-title]");
      if (title) title.textContent = input.value || "木墙板量房与布局建模";
    }
    if (input.dataset.projectField === "panelHeight") {
      document.querySelectorAll("[data-grid-square-side]").forEach((target) => {
        target.textContent = `${formatNumber(gridSquareSide() * 100, 2)}cm`;
      });
      refreshMetrics();
      renderWallAreaSummaryOnly();
    }
  }

  if (input.dataset.boardField) {
    state.board[input.dataset.boardField] = input.value;
  }

  if (input.dataset.roomField) {
    const room = activePage === "model" ? selectedRoom() : activeRoom();
    room[input.dataset.roomField] = input.value;
    if (input.dataset.roomField === "name") {
      const label = document.querySelector(`[data-room-label="${room.id}"]`);
      const heading = document.querySelector("[data-room-heading]");
      if (label) label.textContent = input.value || "未命名房间";
      if (heading) heading.textContent = input.value || "未命名房间";
      renderPlanOnly();
      requestModelRender();
    }
  }

  if (input.dataset.buildingField) {
    const building = activeBuilding();
    building[input.dataset.buildingField] = input.value;
    if (input.dataset.buildingField === "name") {
      const label = document.querySelector(`[data-building-label="${building.id}"]`);
      if (label) label.textContent = input.value || "未命名房子";
    }
  }

  if (input.dataset.layoutRoomField) {
    const room = selectedRoom();
    const field = input.dataset.layoutRoomField;
    room.layout[field] = field === "wallThickness" ? Math.max(0.04, numeric(input.value) || 0.12) : numberValue(input.value, room.layout[field]);
    clampLayout(room);
    renderPlanOnly();
    refreshModelFieldsOnly();
    requestModelRender();
  }

  if (input.hasAttribute("data-layout-wall-length")) {
    const room = selectedRoom();
    const wall = findWall(input.dataset.wallId);
    if (room && wall) {
      setWallLengthFromModel(room, wall, input.value);
      renderPlanOnly();
      refreshModelFieldsOnly();
      requestModelRender();
    }
  }

  if (input.dataset.wallField) {
    const wall = findWall(input.dataset.wallId);
    const room = findRoomForWall(input.dataset.wallId);
    if (wall) {
      wall[input.dataset.wallField] = input.value;
      if (input.dataset.wallField === "length") {
        updateWallLayoutFromRecord(room, wall, input.value);
      }
      if (input.dataset.wallField === "name") {
        const card = input.closest("[data-wall-id]");
        const heading = card?.querySelector("h3");
        if (heading) heading.textContent = input.value || "未命名墙";
        const previewLabel = document.querySelector(`[data-preview-wall-id="${wall.id}"] span`);
        if (previewLabel) previewLabel.textContent = input.value || "未命名墙";
        if (activePage === "model") {
          renderPlanOnly();
          requestModelRender();
        }
      }
      if (input.dataset.wallField === "height") {
        applyPreviewBoxStyle(activeRoom());
        requestModelRender();
      }
    }
  }

  if (input.dataset.wallFaceField) {
    const wall = findWall(input.dataset.wallId);
    if (wall) {
      wall.faces = normalizeWallFaces(wall.faces);
      wall.faces[input.dataset.wallFace][input.dataset.wallFaceField] = input.value;
      refreshMetrics();
      renderModelPropertiesOnly();
    }
  }

  if (input.dataset.openingField) {
    const wall = findWall(input.dataset.wallId);
    const room = findRoomForWall(input.dataset.wallId);
    const opening = wall?.openings.find((item) => item.id === input.dataset.openingId);
    if (opening) {
      const field = input.dataset.openingField;
      opening[field] = input.value;
      if (isArchDimensionField(field)) {
        syncArchOpeningProjection(opening);
        refreshOpeningProjectionFields(opening);
      }
      updateLinkedOpeningFields(opening, wall.id, field);
      if (room) syncOpeningToSharedWalls(room, wall, opening);
      renderPlanOnly();
      requestModelRender();
      refreshMetrics();
    }
  }

  refreshMetrics();
  scheduleSave();
});

photoInput.addEventListener("change", (event) => {
  const files = Array.from(event.target.files || []);
  uploadPhotos(files).catch((error) => {
    console.error(error);
    window.alert("照片上传失败，请检查网络或图片大小。");
    setSyncState("上传失败");
  });
});

importInput.addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  importJson(file).catch((error) => {
    console.error(error);
    window.alert("导入失败，请选择本工具导出的 JSON 备份。");
  });
});

loadProject().catch((error) => {
  console.error(error);
  appEl.innerHTML = '<div class="loading">加载失败，请确认 Python 后台已经启动。</div>';
});
