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
let buildingDialogOpen = false;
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
    openings: [],
    photos: [],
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
  const firstBuilding = newBuilding(1);
  const merged = {
    version: 3,
    projectName: "木墙板量房与布局建模",
    panelHeight: 1.2,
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
  merged.version = 3;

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
      wall.openings = Array.isArray(wall.openings) ? wall.openings : [];
      wall.photos = Array.isArray(wall.photos) ? wall.photos : [];
    });
    ensureRoomLayout(room, roomIndex);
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

function formatNumber(value, digits = 2) {
  if (!Number.isFinite(Number(value))) return "0";
  return Number(value).toFixed(digits).replace(/\.?0+$/, "");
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
  ensureSelection();
}

function allRooms() {
  return state.buildings.flatMap((building) => building.rooms.map((room) => ({ building, room })));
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

function calcOpening(opening) {
  const panelHeight = numeric(state.panelHeight);
  const width = numeric(opening.width);
  const height = numeric(opening.height);
  const sill = numeric(opening.sill);
  const count = Math.max(1, Math.floor(numeric(opening.count) || 1));
  const bottom = Math.max(0, sill);
  const top = bottom + height;
  const overlapHeight = Math.max(0, Math.min(panelHeight, top) - Math.max(0, bottom));
  return width * overlapHeight * count;
}

function calcWall(wall) {
  const panelHeight = numeric(state.panelHeight);
  const gross = numeric(wall.length) * panelHeight;
  const deduction = wall.openings.reduce((sum, opening) => sum + calcOpening(opening), 0);
  const net = Math.max(0, gross - deduction);
  const purchase = net * (1 + numeric(state.wastePercent) / 100);
  const effectiveWidth = numeric(state.board.effectiveWidth) || numeric(state.board.width);
  const boardArea = numeric(state.board.length) * effectiveWidth;
  const boards = boardArea > 0 ? Math.ceil(purchase / boardArea) : 0;
  return { gross, deduction, net, purchase, boards };
}

function calcRoom(room) {
  return room.walls.reduce(
    (total, wall) => {
      const value = calcWall(wall);
      total.gross += value.gross;
      total.deduction += value.deduction;
      total.net += value.net;
      total.purchase += value.purchase;
      total.boards += value.boards;
      return total;
    },
    { gross: 0, deduction: 0, net: 0, purchase: 0, boards: 0 },
  );
}

function calcProject() {
  return allRooms().reduce(
    (total, room) => {
      const value = calcRoom(room.room);
      total.gross += value.gross;
      total.deduction += value.deduction;
      total.net += value.net;
      total.purchase += value.purchase;
      total.boards += value.boards;
      return total;
    },
    { gross: 0, deduction: 0, net: 0, purchase: 0, boards: 0 },
  );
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
    state.version = 3;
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
    version: 3,
    rooms: undefined,
  };
}

async function loadProject() {
  const result = await requestJson("/api/project");
  const needsMigration = !Array.isArray(result.project?.buildings) || result.project.version !== 3;
  state = normalizeProject(result.project);
  selectedRoomId = state.activeRoomId;
  ensureSelection();
  render();
  if (needsMigration) {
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
                <button data-action="export-json">备份</button>
                <button data-action="import-json">导入</button>
              `
              : `
                <button class="primary" data-action="add-room">新增</button>
                <button class="blue" data-action="export-csv">表格</button>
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
            ${metricHtml("项目净面积", "project-net", true)}
            ${metricHtml("项目采购", "project-purchase", false)}
            ${metricHtml("项目木板", "project-boards", false)}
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
  return `
    <section class="panel section material-settings">
      <div class="section-title">
        <h2>板材参数</h2>
      </div>
      <div class="settings">
        <label>墙板高度(m)
          <input data-project-field="panelHeight" inputmode="decimal" value="${html(state.panelHeight)}" />
        </label>
        <label>损耗(%)
          <input data-project-field="wastePercent" inputmode="decimal" value="${html(state.wastePercent)}" />
        </label>
        <label>单板长度(m)
          <input data-board-field="length" inputmode="decimal" value="${html(state.board.length)}" />
        </label>
        <label>单板宽度(m)
          <input data-board-field="width" inputmode="decimal" value="${html(state.board.width)}" />
        </label>
        <label>有效宽度(m)
          <input data-board-field="effectiveWidth" inputmode="decimal" value="${html(state.board.effectiveWidth)}" />
        </label>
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
        ${metricHtml("本房间净面积", "room-net", true)}
        ${metricHtml("门窗扣除", "room-deduction", false)}
        ${metricHtml("含损耗采购", "room-purchase", false)}
        ${metricHtml("估算木板", "room-boards", false)}
      </div>
      <div class="notice">门窗只扣除墙板高度范围内的重叠部分。</div>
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
  const photo = wall?.photos?.[0];
  const imageStyle = photo?.url ? ` style="background-image: url('${html(photo.url)}')"` : "";
  const filled = photo?.url ? " has-photo" : "";
  return `
    <div class="preview-wall ${side}${filled}" data-preview-wall-id="${html(wall?.id || "")}"${imageStyle}>
      <span>${html(wall?.name || "")}</span>
    </div>
  `;
}

function wallHtml(wall) {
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
        <button data-action="choose-photo" data-wall-id="${html(wall.id)}">拍照</button>
      </div>
      <div class="wall-stats">
        <div class="wall-stat"><strong data-wall-metric="${html(wall.id)}:gross">0㎡</strong><span>毛面积</span></div>
        <div class="wall-stat"><strong data-wall-metric="${html(wall.id)}:deduction">0㎡</strong><span>扣除</span></div>
        <div class="wall-stat"><strong data-wall-metric="${html(wall.id)}:boards">0块</strong><span>木板</span></div>
      </div>
      <div class="section">
        <label>墙面备注
          <input data-wall-field="notes" data-wall-id="${html(wall.id)}" value="${html(wall.notes)}" placeholder="例如：左侧门，右侧窗" />
        </label>

        <div class="section-title">
          <h3>门窗</h3>
          <div class="segmented">
            <button data-action="add-opening" data-type="door" data-wall-id="${html(wall.id)}">门</button>
            <button data-action="add-opening" data-type="window" data-wall-id="${html(wall.id)}">窗</button>
            <button data-action="add-opening" data-type="other" data-wall-id="${html(wall.id)}">其他</button>
          </div>
        </div>
        <div class="opening-list">
          ${wall.openings.length ? wall.openings.map((opening) => openingHtml(wall, opening)).join("") : '<div class="empty">暂无门窗记录。</div>'}
        </div>

        <div class="section-title">
          <h3>照片</h3>
        </div>
        <div class="photos">
          ${wall.photos.length ? wall.photos.map((photo) => photoHtml(wall, photo)).join("") : '<div class="empty">点击“拍照”上传这面墙照片。</div>'}
        </div>
      </div>
    </article>
  `;
}

function openingHtml(wall, opening) {
  const fallbackLabel = opening.type === "door" ? "门" : opening.type === "window" ? "窗" : "其他";
  return `
    <div class="opening-row" data-opening-id="${html(opening.id)}">
      <div class="opening-main">
        <label>名称
          <input data-opening-field="label" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}" value="${html(opening.label || fallbackLabel)}" />
        </label>
        <button class="danger" data-action="delete-opening" data-wall-id="${html(wall.id)}" data-opening-id="${html(opening.id)}">删除</button>
      </div>
      <div class="opening-fields">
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
    </div>
  `;
}

function photoHtml(wall, photo) {
  return `
    <div class="photo">
      <img src="${html(photo.url)}" alt="${html(photo.name || wall.name)}" loading="lazy" />
      <button class="danger" data-action="delete-photo" data-wall-id="${html(wall.id)}" data-photo-id="${html(photo.id)}">删除</button>
    </div>
  `;
}

function modelPageHtml() {
  const building = activeBuilding();
  const room = selectedRoom();
  const wall = selectedWall();
  const totalArea = state.rooms.reduce((sum, item) => sum + numeric(item.layout.width) * numeric(item.layout.depth), 0);
  return `
    <main class="model-page">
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

      <section class="mobile-quick-entry" data-mobile-quick>
        ${mobileQuickHtml(room, wall)}
      </section>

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
      <strong>快速录入</strong>
      <span>${html(room.name)}｜${html(wall.name)}</span>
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
      <button class="primary wide" data-action="choose-photo" data-wall-id="${html(wall.id)}">拍照/传图</button>
    </div>
  `;
}

function modelPropertiesHtml(room, wall) {
  if (!room || !wall) return "";
  const sideIndex = wallIndex(room, wall.id);
  const firstPhoto = wall.photos?.[0];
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
      <div class="texture-row">
        <button class="primary" data-action="choose-photo" data-wall-id="${html(wall.id)}">上传贴图</button>
        ${
          firstPhoto
            ? `<div class="texture-chip"><img src="${html(firstPhoto.url)}" alt="${html(wall.name)}" /><span>${html(firstPhoto.name || "墙面贴图")}</span></div>`
            : `<div class="empty">暂无贴图</div>`
        }
      </div>
      <div class="photos texture-gallery">
        ${wall.photos.length ? wall.photos.map((photo) => photoHtml(wall, photo)).join("") : ""}
      </div>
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
  const quick = document.querySelector("[data-mobile-quick]");
  if (quick) quick.innerHTML = mobileQuickHtml(room, wall);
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

  setMetric("project-net", `${formatNumber(project.net)}㎡`);
  setMetric("project-purchase", `${formatNumber(project.purchase)}㎡`);
  setMetric("project-boards", `${project.boards}块`);
  setMetric("project-rooms", `${state.buildings.length}栋/${roomCount}间`);
  setMetric("room-net", `${formatNumber(roomTotal.net)}㎡`);
  setMetric("room-deduction", `${formatNumber(roomTotal.deduction)}㎡`);
  setMetric("room-purchase", `${formatNumber(roomTotal.purchase)}㎡`);
  setMetric("room-boards", `${roomTotal.boards}块`);

  room.walls.forEach((wall) => {
    const value = calcWall(wall);
    setWallMetric(wall.id, "gross", `${formatNumber(value.gross)}㎡`);
    setWallMetric(wall.id, "deduction", `${formatNumber(value.deduction)}㎡`);
    setWallMetric(wall.id, "boards", `${value.boards}块`);
  });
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
          return { ...opening, id: newOpeningId };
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

function addOpening(wallId, type) {
  const wall = findWall(wallId);
  if (!wall) return;
  wall.openings.push({
    id: makeId("opening"),
    type,
    label: type === "door" ? "门" : type === "window" ? "窗" : "其他",
    width: "",
    height: type === "door" ? "2.1" : "",
    sill: type === "window" ? "0.8" : "0",
    count: 1,
  });
  scheduleSave();
  render();
}

function deleteOpening(wallId, openingId) {
  const wall = findWall(wallId);
  if (!wall) return;
  wall.openings = wall.openings.filter((opening) => opening.id !== openingId);
  scheduleSave();
  render();
}

function deletePhoto(wallId, photoId) {
  const wall = findWall(wallId);
  if (!wall) return;
  wall.photos = wall.photos.filter((photo) => photo.id !== photoId);
  requestJson(`/api/photos/${encodeURIComponent(photoId)}`, { method: "DELETE" }).catch(console.error);
  scheduleSave();
  render();
}

function exportJson() {
  download(`${state.projectName || "wood-panel"}-backup.json`, JSON.stringify(projectForSave(), null, 2), "application/json");
}

function exportCsv() {
  const rows = [["房子", "房间", "墙面", "墙长m", "墙高m", "毛面积㎡", "扣除㎡", "净面积㎡", "含损耗采购㎡", "估算木板块数", "门窗", "备注"]];
  state.buildings.forEach((building) => {
    building.rooms.forEach((room) => {
      room.walls.forEach((wall) => {
        const value = calcWall(wall);
        const openings = wall.openings
          .map((opening) => `${opening.label || opening.type} 宽${opening.width || 0} 高${opening.height || 0} 离地${opening.sill || 0} 数${opening.count || 1}`)
          .join("；");
        rows.push([
          building.name,
          room.name,
          wall.name,
          wall.length,
          wall.height,
          formatNumber(value.gross),
          formatNumber(value.deduction),
          formatNumber(value.net),
          formatNumber(value.purchase),
          value.boards,
          openings,
          wall.notes || room.notes || building.notes || "",
        ]);
      });
    });
  });
  const csv = rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
  download(`${state.projectName || "wood-panel"}-用量表.csv`, `\ufeff${csv}`, "text/csv;charset=utf-8");
}

function csvCell(value) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

function download(filename, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

async function importJson(file) {
  const payload = JSON.parse(await file.text());
  state = normalizeProject(payload);
  ensureSelection();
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
  setSyncState("上传中");
  for (const file of files) {
    const compressed = await compressImage(file);
    const body = new FormData();
    body.append("file", compressed);
    const photo = await requestJson("/api/photos", { method: "POST", body });
    wall.photos.push(photo);
  }
  pendingPhotoWallId = null;
  scheduleSave();
  render();
}

function handlePlanPointerDown(event) {
  if (activePage !== "model") return false;
  const svg = event.target.closest("[data-plan-svg]");
  if (!svg) return false;

  const resizeHandle = event.target.closest("[data-resize-room-id]");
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
  } else if (wallLine) {
    selectWall(wallLine.dataset.planWallId);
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
  if (planDrag.type === "move") {
    const primaryStart = planDrag.startLayouts?.[planDrag.roomId] || planDrag.startLayout;
    let deltaX = snapValue(Math.max(0, primaryStart.x + point.x - planDrag.startPoint.x)) - primaryStart.x;
    let deltaY = snapValue(Math.max(0, primaryStart.y + point.y - planDrag.startPoint.y)) - primaryStart.y;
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
  if (planDrag.type === "move" || planDrag.type === "resize") {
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
    { index: 0, length: width, px: x + width / 2, pz: z, rotY: 0 },
    { index: 1, length: depth, px: x + width, pz: z + depth / 2, rotY: Math.PI / 2 },
    { index: 2, length: width, px: x + width / 2, pz: z + depth, rotY: Math.PI },
    { index: 3, length: depth, px: x, pz: z + depth / 2, rotY: -Math.PI / 2 },
  ];

  wallData.forEach((data) => {
    const wall = room.walls[data.index];
    const height = numeric(wall.height) || 2.8;
    const material = wallMaterial(wall, data.index);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(data.length, height), material);
    mesh.position.set(data.px, height / 2, data.pz);
    mesh.rotation.y = data.rotY;
    mesh.userData.wallId = wall.id;
    group.add(mesh);

    const edge = new THREE.LineSegments(
      new THREE.EdgesGeometry(mesh.geometry),
      new THREE.LineBasicMaterial({
        color: wall.id === selectedWallId ? 0xe06d2f : 0x596761,
        linewidth: 1,
      }),
    );
    edge.position.copy(mesh.position);
    edge.rotation.copy(mesh.rotation);
    group.add(edge);
  });
}

function wallMaterial(wall, index) {
  const photo = wall.photos?.[0];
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
  return new THREE.MeshStandardMaterial({
    color: colors[index % colors.length],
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
    render();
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
  if (action === "choose-photo") {
    pendingPhotoWallId = button.dataset.wallId;
    photoInput.value = "";
    photoInput.click();
  }
  if (action === "delete-photo") deletePhoto(button.dataset.wallId, button.dataset.photoId);
  if (action === "export-json") exportJson();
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

  if (input.dataset.openingField) {
    const wall = findWall(input.dataset.wallId);
    const opening = wall?.openings.find((item) => item.id === input.dataset.openingId);
    if (opening) opening[input.dataset.openingField] = input.value;
  }

  if (activePage === "record") {
    refreshMetrics();
  }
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
