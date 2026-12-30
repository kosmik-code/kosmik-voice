// Pure tile model shared by the overlay and the editor preview (and node tests).
// Input: validated config, one preset, a voice snapshot { members: [...] }.
// Output: ordered tiles with the state and image the overlay should draw.

const asset = (name) => (name ? `/assets/${encodeURIComponent(name)}` : "");

function stateOf(m) {
  if (!m) return "offline";
  if (m.deafened) return "deafened";
  if (m.muted) return "muted";
  return m.speaking ? "talking" : "idle";
}

function pickImage(images, state, avatar) {
  const order = {
    offline: [images.idle],
    idle: [images.idle],
    talking: [images.talking, images.idle],
    muted: [images.muted, images.idle],
    deafened: [images.deafened, images.muted, images.idle],
  }[state];
  const name = order.find(Boolean);
  return name ? asset(name) : avatar || null;
}

const EMPTY_IMAGES = { idle: "", talking: "", muted: "", deafened: "" };

function tile(user, member, slotIndex, style, out = false) {
  const state = stateOf(member);
  const images = user?.images ?? EMPTY_IMAGES;
  return {
    id: user?.id ?? member.id,
    state,
    name: user?.displayName || member?.name || `Slot ${slotIndex + 1}`,
    role: user?.role || "",
    roleColor: user?.roleColor || "",
    image: pickImage(images, state, member?.avatarUrl),
    hidden: Boolean(style?.hideWhenSilent) && state !== "talking",
    // Hidden whatever happens (talking too): muted with hideMuted, or everyone when you're alone.
    out,
  };
}

export function buildTiles(config, preset, voice) {
  const members = voice?.members ?? [];
  const byId = new Map(members.map((m) => [m.id, m]));
  const users = new Map((config?.users ?? []).map((u) => [u.id, u]));
  const style = preset?.style;

  const first = preset?.users ?? [];
  const last = preset?.usersAfter ?? [];
  const listed = [...first, ...last];
  // The call you follow always has you in it, so one person in it means you're alone.
  const alone = Boolean(style?.hideWhenAlone) && members.length === 1;
  const out = (m) => alone || (Boolean(style?.hideMuted) && Boolean(m?.muted || m?.deafened));

  if (preset?.mode === "slots") {
    // Slots keep their places: a hidden one leaves its gap.
    const ids = listed.length ? listed : [...users.keys()];
    return ids.map((id, i) => tile(users.get(id), byId.get(id), i, style, out(byId.get(id))));
  }

  // Listed people at the start, then everyone else in the call, then the people listed after everyone else.
  // Whoever is out is left off, so the rest close up.
  const present = (ids) => ids.filter((id) => byId.has(id)).map((id) => byId.get(id));
  const others = preset.showUnlisted === false ? [] : members.filter((m) => !listed.includes(m.id));
  return [...present(first), ...others, ...present(last)].filter((m) => !out(m)).map((m, i) => tile(users.get(m.id), m, i, style));
}

export function findPreset(config, id) {
  return config?.presets?.find((p) => p.id === id) ?? null;
}

const DEMO_COLORS = ["#6fc2b0", "#e98a9b", "#ffcf8b", "#b79cff", "#7b4a6e", "#9a6a4f"];

function demoAvatar(i, label) {
  const letter = (label || "?").trim().charAt(0).toUpperCase() || "?";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" shape-rendering="crispEdges"><rect width="16" height="16" fill="${DEMO_COLORS[i % DEMO_COLORS.length]}"/><text x="8" y="12" font-family="Consolas,monospace" font-weight="700" font-size="10" text-anchor="middle" fill="#100f1c">${letter.replace(/[<&"]/g, "")}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * Fake voice snapshot to position the overlay without a call.
 * tick = number: everyone present, speaker rotates. tick = "static": talking, idle, muted, deafened, then absent.
 * labels: names for sample guests and unnamed users (the editor passes them in its own language).
 */
export function demoVoice(config, preset, tick, labels = { guest: (n) => `Guest ${n}`, user: (n) => `User ${n}` }) {
  const users = config?.users ?? [];
  const last = preset?.usersAfter ?? [];
  const first = preset?.users?.length || last.length ? [...(preset?.users ?? [])] : users.map((u) => u.id);
  const names = new Map(users.map((u) => [u.id, u.displayName]));
  // Reactive previews pad with guests (standing in for everyone else in the call, so they go between the two
  // lists); slots show exactly the configured slots.
  const guests = [];
  if (preset?.mode !== "slots") for (let n = 1; first.length + guests.length + last.length < 4; n++) guests.push(`demo-${n}`);
  let ids = [...first, ...guests, ...last];
  if (tick === "static") ids = ids.slice(0, 4);
  const members = ids.map((id, i) => {
    const name = names.get(id) || (id.startsWith("demo-") ? labels.guest(id.slice(5)) : labels.user(i + 1));
    const s = tick === "static" ? i : -1;
    return {
      id,
      name,
      avatarUrl: demoAvatar(i, name),
      speaking: tick === "static" ? s === 0 : i === Number(tick) % ids.length,
      muted: s === 2,
      deafened: s === 3,
    };
  });
  return { channel: { id: "demo", name: "Demo", guildId: null }, members };
}

/** How many people a box-placed preset is sized for: every slot, or the preset's "room for" count. */
export function boxCount(config, preset) {
  if (preset?.mode === "slots") return Math.max(1, (preset.users?.length ?? 0) + (preset.usersAfter?.length ?? 0) || config?.users?.length || 1);
  return Math.max(1, preset?.layout?.room ?? 4);
}

/** Height the name label adds under a tile, from its margin, padding and 1.25 line height in overlay.css. */
function nameHeight(theme, frameW, nameSize) {
  const margin = {
    neon: Math.max(2, frameW * 0.45) + 12,
    comic: Math.max(3, frameW * 1.1) + Math.max(4, frameW * 1.4) + 12,
    glass: 12,
  }[theme] ?? frameW + 10;
  return margin + (theme === "neon" ? 6 : 8) + nameSize * 1.25;
}

/**
 * How far each theme draws outside its tiles, per side: frames, shadows, glows, badges, long names and the
 * talking animation. Follows overlay.css, so change both together. Blurs count at 75%: the rest is invisible.
 */
function boxBleed(preset, size, gap, frameW, nameH) {
  const s = preset?.style ?? {};
  const theme = preset?.theme;
  const names = s.showNames !== false;
  const frame = s.frame !== false;
  const glow = s.talkGlow !== false;
  const anim = s.talkAnimation ?? "bounce";
  const comic = theme === "comic";
  const out = { top: 0, right: 0, bottom: 0, left: 0 };
  // Tilt or pop (comic) and lift (glass) move the whole picture, with everything drawn around it.
  const pop = comic ? size * (anim === "none" ? 0.025 : 0.035) : 0;
  const lift = theme === "glass" && anim !== "none" ? size * 0.04 : 0;
  const around = (top, right, bottom, left) => {
    out.top = Math.max(out.top, top + pop + lift);
    out.right = Math.max(out.right, right + pop);
    // The name sits below the picture and covers what the picture draws there.
    out.bottom = Math.max(out.bottom, bottom + pop - nameH);
    out.left = Math.max(out.left, left + pop);
  };
  const even = (v) => around(v, v, v, v);
  const soft = (blur, spread = 0) => spread + blur * 0.75;

  const [up, side] = {
    bounce: comic ? [0.21, 0.045] : [0.07, 0], shake: [0.028, 0.055], pulse: [0.055, 0.027],
  }[anim] ?? [0, 0];
  around(up * size, side * size, 0, side * size);

  if (comic) {
    const line = frame ? Math.max(3, frameW * 1.1) : 0;
    const shadow = (line + Math.max(4, frameW * 1.4)) * 1.07; // grows with the talking pop
    around(line, shadow, shadow, line);
  } else if (theme === "neon") {
    if (glow) even(soft(size * 0.1, size * 0.02));
  } else if (theme === "glass") {
    if (frame) around(soft(28) - 10, soft(28), soft(28) + 10, soft(28));
    even(glow ? soft(size * 0.12, size * 0.015) : 2);
  } else if (theme === "clean") {
    if (frame) around(Math.max(frameW, soft(24) - 8), soft(24), soft(24) + 8, soft(24));
    if (glow) even(soft(28, 6));
  } else if (frame) {
    around(frameW, frameW + 12, frameW + 12, frameW);
  }

  if (s.showMuteIcon !== false) {
    const [top, right] = { clean: [3, 3], neon: [soft(10, 1), soft(10, 1)], comic: [6, 10], glass: [5, 9] }[theme] ?? [3, 8];
    around(size * 0.06 + top, size * 0.06 + right, 0, 0);
  }
  if (s.showRoles !== false) {
    const [top, left] = { comic: [size * 0.055 + 5, 5], glass: [4, 6] }[theme] ?? [0, 0];
    around(size * 0.07 + top, 0, 0, size * 0.05 + left);
  }
  if (names) {
    // A long name may be wider than its tile (see .is-box .name).
    const over = Math.min(40, gap) / 2;
    const wide = comic ? (size + 2 * over) * 0.03 : 0;
    const [right, bottom, left] = {
      clean: [0, 0, 0], neon: [0, 0, 0], comic: [7 + wide, 7 + wide, 3 + wide], glass: [11, 15, 11],
    }[theme] ?? [12, 12, 4];
    out.right = Math.max(out.right, over + right);
    out.bottom = Math.max(out.bottom, bottom);
    out.left = Math.max(out.left, over + left);
  }
  for (const k of Object.keys(out)) out[k] = Math.ceil(out[k]);
  return out;
}

const evenUp = (v) => Math.ceil(v / 2) * 2;

/**
 * Box placement: the browser source is only as big as its people need, so it can be moved and resized in OBS
 * (by hand, or per game by Kosmik Layouts). Returns the source size for a full box (`room` people, or one per
 * slot), the grid columns and the bleed: room on each side for what the theme draws outside its tiles.
 */
export function boxLayout(config, preset) {
  const n = boxCount(config, preset);
  const l = preset?.layout ?? {};
  const cols = l.direction === "column" ? 1 : l.direction === "grid" ? Math.min(n, l.columns ?? 4) : n;
  const { width, height, bleed } = contentSize(preset, cols, Math.ceil(n / cols));
  return { count: n, cols, bleed, width: evenUp(width), height: evenUp(height) };
}

/** Full-size width and height of cols x rows tiles, with padding and bleed. */
function contentSize(preset, cols, rows) {
  const l = preset?.layout ?? {};
  const s = preset?.style ?? {};
  const size = l.size ?? 160;
  const gap = l.gap ?? 24;
  const padding = l.padding ?? 24;
  const frameW = Math.max(3, Math.round(size / 26));
  const nameH = s.showNames === false ? 0 : nameHeight(preset?.theme, frameW, s.nameSize ?? 22);
  const bleed = boxBleed(preset, size, gap, frameW, nameH);
  return {
    bleed,
    width: cols * size + (cols - 1) * gap + 2 * padding + bleed.left + bleed.right,
    height: rows * (size + nameH) + (rows - 1) * gap + 2 * padding + bleed.top + bleed.bottom,
  };
}

/** Source size that hugs the `count` people on screen. Never bigger than the full box: past that they shrink. */
export function liveBox(config, preset, count) {
  const full = boxLayout(config, preset);
  const direction = preset?.layout?.direction;
  const cols = direction === "column" ? 1 : direction === "grid" ? liveColumns(full, count) : count;
  const { width, height } = contentSize(preset, cols, Math.ceil(count / cols));
  const k = boxScale(full.width, full.height, width, height);
  // The tiny margin keeps floating point noise from adding two pixels.
  return { width: evenUp(width * k - 1e-6), height: evenUp(height * k - 1e-6) };
}

/** Use only occupied grid tracks so a small call stays on its chosen edge. */
export function liveColumns(box, count) {
  return Math.max(1, Math.min(box.cols, count));
}

/** The measured list includes padding and bleed. Scale the margins with the tiles
 * so even a browser viewport smaller than the original margins can show the call. */
export function boxScale(width, height, contentWidth, contentHeight) {
  if (Math.min(width, height, contentWidth, contentHeight) <= 0) return 1;
  return Math.min(1, width / contentWidth, height / contentHeight);
}
