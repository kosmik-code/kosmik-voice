// Overlay renderer. Live mode: /overlay/<preset> connects to /ws.
// Preview mode (?preview=1, inside the editor iframe): data arrives by postMessage from the same origin.
import { buildTiles, findPreset, demoVoice, boxLayout, boxScale, liveBox, liveColumns } from "/shared/model.js";

const params = new URLSearchParams(location.search);
let presetId = decodeURIComponent(location.pathname.split("/")[2] || "") || params.get("preset") || "main";
const preview = params.get("preview") === "1";
const debug = params.get("debug") === "1";
// ?demo=1 rotates a fake speaker over the configured users; ?demo=static freezes every state.
const demo = params.get("demo");
let demoTick = 0;
// ?bg=busy (colourful test pattern) or ?bg=404850 (hex) paints a backdrop to judge legibility; OBS never needs it.
const bg = params.get("bg");
if (bg === "busy") {
  document.body.style.background =
    "repeating-linear-gradient(45deg, rgba(255,255,255,0.25) 0 40px, transparent 40px 80px), linear-gradient(90deg, #ff4d6d, #ffd23f, #3ddc97, #2fb7ff, #9b5de5, #fff1e6)";
} else if (bg && /^[0-9a-f]{6}$/i.test(bg)) {
  document.body.style.background = `#${bg}`;
}

const stage = document.getElementById("stage");
const list = document.getElementById("tiles");
const debugBox = document.getElementById("debug");

const ICON_MIC_OFF =
  '<svg viewBox="0 0 16 16" shape-rendering="crispEdges" fill="currentColor"><path d="M6 1h4v1h1v6h-1v1H6V8H5V2h1zM3 6h1v2h1v1h1v1h4V9h1V8h1V6h1v2h-1v1h-1v1h-1v1H9v2h2v1H5v-1h2v-2H6v-1H5v-1H4V9H3z"/><path d="M1 1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1H9V9H8V8H7V7H6V6H5V5H4V4H3V3H2V2H1z"/></svg>';
const ICON_DEAF =
  '<svg viewBox="0 0 16 16" shape-rendering="crispEdges" fill="currentColor"><path d="M5 2h6v1h1v1h1v2h1v6h-3V8h2V6h-1V4h-1V3H5v1H4v2H3v2h2v4H2V6h1V4h1V3h1z"/><path d="M1 1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v2h-2v-1h-1v-1h-1v-1h-1v-1h-1v-1H9V9H8V8H7V7H6V6H5V5H4V4H3V3H2V2H1z"/></svg>';

let state = { config: null, voice: { channel: null, members: [] }, status: null };
const nodes = new Map();
const THEME_COLORS = {
  frameColor: "--c-frame", boxColor: "--c-box", nameColor: "--c-name",
  nameBg: "--c-name-bg", nameBorder: "--c-name-border", accentColor: "--c-accent",
};

// Discord sends SPEAKING_STOP on every short pause between words. Dropping "talking" at once restarted the
// animation and flickered the dim/glow several times per sentence, so a tile stays "talking" for a short hold.
const TALK_HOLD_MS = 300;
const talkSeen = new Map(); // tile id -> last time it was really talking
let holdTimer = null;

function heldState(t, now) {
  if (t.state === "talking") {
    talkSeen.set(t.id, now);
    return "talking";
  }
  const last = talkSeen.get(t.id);
  if (t.state === "idle" && last !== undefined && now - last < TALK_HOLD_MS) return "talking";
  talkSeen.delete(t.id);
  return t.state;
}

function applyPreset(p, count) {
  const { layout: l, style: s } = p;
  const radius = { square: "0px", rounded: `${Math.round(l.size * 0.16)}px`, circle: "50%" }[s.shape];
  const anchored = (l.anchor ?? "none") !== "none";
  const [alignY, alignX] = anchored ? l.anchor.split("-") : [l.alignY, l.alignX];
  // Box placement: the page is the box OBS moves around, so offsets don't apply and a grid uses only the
  // columns it needs. The bleed keeps names, glows and badges inside the page.
  const box = l.placement === "box" ? boxLayout(state.config, p) : null;
  const columns = box ? liveColumns(box, count) : l.columns;
  const vars = {
    "--size": `${l.size}px`, "--gap": `${l.gap}px`, "--pad": `${l.padding}px`, "--cols": columns,
    "--box-pad": box ? ["top", "right", "bottom", "left"].map((side) => `${l.padding + box.bleed[side]}px`).join(" ") : "0",
    "--talk": s.talkColor, "--idle-dim": s.idleDim, "--mute-dim": s.muteDim,
    "--name-size": `${s.nameSize}px`, "--radius": radius,
    "--frame-w": `${Math.max(3, Math.round(l.size / 26))}px`,
  };
  for (const [k, v] of Object.entries(vars)) stage.style.setProperty(k, String(v));
  // Optional theme colours: unset ("") removes the variable so the theme falls back to its own colour.
  for (const [k, v] of Object.entries(THEME_COLORS)) {
    if (s[k]) stage.style.setProperty(v, s[k]);
    else stage.style.removeProperty(v);
  }
  stage.style.transform = !box && (l.offsetX || l.offsetY) ? `translate(${l.offsetX}px, ${l.offsetY}px)` : "";
  stage.className = [
    `theme-${p.theme}`, box ? "is-box" : "", anchored ? "is-anchored" : "",
    `shape-${s.shape}`, `dir-${l.direction}`, `ax-${alignX}`, `ay-${alignY}`,
    s.frame ? "has-frame" : "", s.talkGlow ? "" : "no-glow",
    s.showNames ? "" : "no-names", s.showRoles ? "" : "no-roles", s.showMuteIcon ? "" : "no-mute-icon",
    s.nameStripe === false ? "no-name-stripe" : "",
  ].filter(Boolean).join(" ");
  return { columns, bottomGrid: anchored && alignY === "bottom" && l.direction === "grid" };
}

function makeNode() {
  const el = document.createElement("div");
  el.className = "tile";
  el.innerHTML = '<div class="box"><img alt=""><div class="ph"></div><div class="mute"></div><div class="role"></div></div><div class="name"></div>';
  const img = el.querySelector("img");
  img.addEventListener("error", () => {
    img.hidden = true;
  });
  return el;
}

function render() {
  const preset = findPreset(state.config, presetId);
  if (!preset) {
    list.replaceChildren();
    showDebug(`preset "${presetId}" not found`);
    return;
  }
  const voice = demo ? demoVoice(state.config, preset, demo === "static" ? "static" : demoTick) : state.voice;
  const tiles = buildTiles(state.config, preset, voice);
  const { columns, bottomGrid } = applyPreset(preset, tiles.length);
  const rows = Math.ceil(tiles.length / columns);
  const now = performance.now();
  let holding = false;
  const seen = new Set();
  const ordered = tiles.map((t, i) => {
    seen.add(t.id);
    let el = nodes.get(t.id);
    if (!el) {
      el = makeNode();
      nodes.set(t.id, el);
    }
    // CSS fills each row from the anchored side. Put the first row at the bottom when growing up.
    el.style.gridRowStart = bottomGrid ? rows - Math.floor(i / columns) : "";
    const shown = demo === "static" ? t.state : heldState(t, now);
    if (shown !== t.state) holding = true;
    el.dataset.state = shown;
    const hidden = t.out || (t.hidden && shown !== "talking");
    const asset = Boolean(t.image?.startsWith("/assets/"));
    // has-asset: custom image (maybe a transparent cut-out); themes can outline its alpha instead of the box.
    el.className = `tile anim-${preset.style.talkAnimation}${hidden ? " is-hidden" : ""}${asset ? " has-asset" : ""}`;
    const img = el.querySelector("img");
    if (t.image) {
      // Only touch src when it changes so GIFs keep playing and nothing flickers.
      if (img.getAttribute("src") !== t.image) {
        img.hidden = false;
        img.setAttribute("src", t.image);
      }
      img.classList.toggle("is-asset", asset);
    } else {
      img.removeAttribute("src");
      img.hidden = true;
    }
    el.querySelector(".ph").textContent = preset.style.offlineText;
    el.querySelector(".mute").innerHTML = t.state === "deafened" ? ICON_DEAF : t.state === "muted" ? ICON_MIC_OFF : "";
    const role = el.querySelector(".role");
    role.textContent = t.role;
    role.style.setProperty("--role-bg", t.roleColor || "");
    if (!t.roleColor) role.style.removeProperty("--role-bg");
    el.querySelector(".name").textContent = t.name;
    return el;
  });
  for (const [id, el] of nodes) if (!seen.has(id)) nodes.delete(id) && el.remove();
  for (const id of talkSeen.keys()) if (!seen.has(id)) talkSeen.delete(id);
  clearTimeout(holdTimer);
  holdTimer = holding ? setTimeout(render, TALK_HOLD_MS) : null;
  // Reorder without recreating nodes.
  ordered.forEach((el, i) => {
    if (list.children[i] !== el) list.insertBefore(el, list.children[i] ?? null);
  });
  fitBox();
  drawn = { preset, count: tiles.length };
  fitSource();
  showDebug();
}

/** Box placement: if more people join than the box has room for (or OBS made the source smaller), shrink
 *  them towards the chosen corner instead of cutting anyone off. */
function fitBox() {
  list.style.transform = "";
  if (!stage.classList.contains("is-box")) return;
  const rect = list.getBoundingClientRect();
  const k = boxScale(stage.clientWidth, stage.clientHeight, rect.width, rect.height);
  if (k < 1) list.style.transform = `scale(${k})`;
}

// Inside OBS, a box-placed source hugs the people on screen, so its outline in OBS is easy to grab and place.
// The page asks the app, which resizes the source. Without OBS's WebSocket server the box just keeps its size.
let drawn = null; // last { preset, count } drawn
let asked = ""; // size already requested, so voice updates don't repeat it
let askTimer = null;
let retries = 0;

function fitSource() {
  if (preview || !window.obsstudio) return;
  // Nobody on screen: keep the last size, there's nothing to hug.
  const active = drawn?.count > 0 && drawn.preset.layout.placement === "box";
  const size = active ? liveBox(state.config, drawn.preset, drawn.count) : null;
  if (!size || (size.width === window.innerWidth && size.height === window.innerHeight)) {
    clearTimeout(askTimer);
    asked = "";
    retries = 0;
    return;
  }
  const key = `${size.width}x${size.height}`;
  if (key === asked) return;
  asked = key;
  clearTimeout(askTimer);
  const full = boxLayout(state.config, drawn.preset);
  const body = JSON.stringify({ preset: presetId, search: location.search, ...size, fullWidth: full.width, fullHeight: full.height });
  // Make room at once; wait a moment before shrinking in case the person comes straight back.
  const grows = size.width > window.innerWidth || size.height > window.innerHeight;
  askTimer = setTimeout(async () => {
    const r = await fetch("/api/obs/resize", { method: "POST", headers: { "Content-Type": "application/json" }, body })
      .then((res) => res.json()).catch(() => null);
    // OBS loads its sources before its WebSocket server is up.
    if (asked !== key || r?.error !== "obs_closed" || retries >= 12) return;
    askTimer = setTimeout(() => {
      retries++;
      asked = "";
      fitSource();
    }, 5000);
  }, grows ? 0 : 1000);
}

window.addEventListener("resize", () => {
  fitBox();
  asked = "";
  fitSource();
});

function showDebug(extra = "") {
  if (!debug) return;
  debugBox.hidden = false;
  const s = state.status ? `${state.status.state}${state.status.message ? ` (${state.status.message})` : ""}` : "no server";
  const ch = state.voice?.channel ? `#${state.voice.channel.name} · ${state.voice.members.length}` : "no channel";
  debugBox.textContent = `${presetId} · ${s} · ${ch}${extra ? ` · ${extra}` : ""}`;
}

// Overlay code version this page loaded with. When the server reports another one (app updated, or restarted
// with new files), reload so OBS picks up the new code without "Refresh cache of current page".
let loadedBuild = null;
function checkBuild(build) {
  if (!build) return false;
  if (loadedBuild === null) loadedBuild = build;
  if (build === loadedBuild) return false;
  location.reload();
  return true;
}

function onMessage(msg) {
  if ((msg.type === "hello" || msg.type === "build") && checkBuild(msg.build)) return;
  // Hidden from the tray, the hotkey or the editor: fade out, keep rendering underneath.
  if (msg.type === "hello" || msg.type === "hidden") document.body.classList.toggle("kv-hidden", msg.hidden === true);
  if (msg.type === "hidden") return;
  if (msg.type === "hello") state = { config: msg.config, voice: msg.voice, status: msg.status };
  else if (msg.type === "config") state.config = msg.config;
  else if (msg.type === "voice") state.voice = msg.voice;
  else if (msg.type === "status") state.status = msg.status;
  else return;
  render();
}

function connect() {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
  ws.onclose = () => {
    clearTimeout(holdTimer);
    talkSeen.clear();
    nodes.clear();
    list.replaceChildren();
    state = { config: null, voice: { channel: null, members: [] }, status: null };
    showDebug("reconnecting");
    setTimeout(connect, 2000);
  };
}

if (preview) {
  window.addEventListener("message", (e) => {
    if (e.origin !== location.origin || e.data?.type !== "preview") return;
    if (e.data.presetId) presetId = e.data.presetId;
    state = { config: e.data.config, voice: e.data.voice, status: { state: "preview", message: "" } };
    render();
  });
  window.parent.postMessage({ type: "preview-ready" }, location.origin);
} else {
  connect();
  if (demo && demo !== "static") {
    setInterval(() => {
      demoTick++;
      if (state.config) render();
    }, 1400);
  }
}
