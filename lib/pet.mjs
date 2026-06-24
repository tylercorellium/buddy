// Buddy's XP / level progression — earned by interacting with the device.
// (The old Tamagotchi vital stats + mood were removed; this is now a light
// progression layer fueled purely by real device usage.)

const HOUR = 3600000;
const DAY = 86400000;
const XP_PER_LEVEL = 50;

// Tool names that *act on / instrument* the device (worth more) vs. read it.
const ACTION_TOOL_RE =
  /(run|start|install|create|enable|disable|delete|kill|set|send|upload|reboot|stop|pause|unpause|lock|unlock|rotate|write|attach|hook|restore|snapshot|assessment|exec|input|monitor|tap|swipe|press|type)/i;

export function classifyTool(name) {
  return ACTION_TOOL_RE.test(name || "") ? "action" : "read";
}

export function fresh(now) {
  return { xp: 0, bornAt: now, lastTick: now };
}

// No vital-stat decay anymore; just keep the timestamp current.
export function tick(pet, now) {
  if (!pet) return fresh(now);
  return { ...pet, lastTick: now };
}

// XP for one device tool call: active instrumentation is worth more than reads.
export function applyToolReward(pet, name) {
  const p = { ...pet };
  p.xp = (p.xp || 0) + (classifyTool(name) === "action" ? 5 : 3);
  return p;
}

export function nourishFromTools(pet, toolNames = []) {
  return toolNames.reduce((p, n) => applyToolReward(p, n), pet);
}

// Tiny baseline for a conversation turn (chatting barely counts — real growth
// comes from operating the device).
export function nourishMessage(pet) {
  return { ...pet, xp: (pet.xp || 0) + 1 };
}

// Console-activity heartbeat: reward growth of the device console log since the
// last sample, so using the device directly (producing output) also earns XP.
export function nourishConsole(pet, len) {
  const p = { ...pet };
  if (typeof p.lastConsoleLen !== "number") {
    p.lastConsoleLen = len; // first sample: baseline only
    return p;
  }
  let delta = len - p.lastConsoleLen;
  if (delta < 0) delta = 0; // log rotated/cleared
  p.lastConsoleLen = len;
  if (delta > 0) p.xp = (p.xp || 0) + Math.min(Math.floor(delta / 500), 10);
  return p;
}

export function level(pet) {
  return Math.floor((pet.xp || 0) / XP_PER_LEVEL) + 1;
}

export function view(pet, now) {
  const lvl = level(pet);
  return {
    xp: pet.xp || 0,
    level: lvl,
    xpInto: (pet.xp || 0) - (lvl - 1) * XP_PER_LEVEL,
    xpFor: XP_PER_LEVEL,
    ageDays: Math.floor((now - (pet.bornAt || now)) / DAY),
  };
}
