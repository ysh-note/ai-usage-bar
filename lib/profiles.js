'use strict';
// 하단 상태바 프로필(내장 프리셋 + 사용자 저장 프로필)을 관리한다.
// vscode 모듈에 의존하지 않으므로 단위 테스트와 설정 정규화에 그대로 쓸 수 있다.

const BUILTIN_PROFILES = [
  {
    id: 'default',
    name: '기본 (아이콘 + 잔여 막대 + 리셋)',
    description: 'Claude(주간) · GPT(5h) · Gemini(5h) 아이콘, 남은 막대, 남은 %, 리셋시각',
    builtin: true,
    barMode: 'left',
    items: [
      { text: '$(aiusage-claude) Claude {claude.weekly.leftPill} {claude.weekly.left}%({claude.weekly.resetAt})', color: '#d98e1f' },
      { text: '$(aiusage-codex) GPT {codex.5h.leftPill} {codex.5h.left}%({codex.5h.resetAt})', color: '#10b981' },
      { text: '$(aiusage-gemini) Gemini {gemini.5h.leftPill} {gemini.5h.left}%({gemini.5h.resetAt})', color: '#a78bfa' },
    ],
  },
  {
    id: 'rings-focus',
    name: '쿼터링 (아이콘 + 링 + 리셋)',
    description: '슬림한 원형 도넛 링, 남은 %, 리셋시각 + 링 툴팁',
    builtin: true,
    barMode: 'left',
    tooltip: 'rings',
    items: [
      { text: '$(aiusage-claude) Claude {claude.weekly.leftRing} {claude.weekly.left}%({claude.weekly.resetAt})', color: '#d98e1f' },
      { text: '$(aiusage-codex) GPT {codex.5h.leftRing} {codex.5h.left}%({codex.5h.resetAt})', color: '#10b981' },
      { text: '$(aiusage-gemini) Gemini {gemini.5h.leftRing} {gemini.5h.left}%({gemini.5h.resetAt})', color: '#a78bfa' },
    ],
  },
  {
    id: 'rings-compact',
    name: '쿼터링 초간결 (아이콘 + 링)',
    description: '최소 가로 폭으로 에이전트 아이콘 + 원형 링 + 남은 %만 표시',
    builtin: true,
    barMode: 'left',
    tooltip: 'rings',
    items: [
      { text: '$(aiusage-claude) {claude.weekly.leftRing} {claude.weekly.left}%', color: '#d98e1f' },
      { text: '$(aiusage-codex) {codex.5h.leftRing} {codex.5h.left}%', color: '#10b981' },
      { text: '$(aiusage-gemini) {gemini.5h.leftRing} {gemini.5h.left}%', color: '#a78bfa' },
    ],
  },
  {
    id: 'icon-left-compact',
    name: '아이콘 잔여 막대 (초간결)',
    description: '이름 없이 아이콘 + 남은 막대 + % + 리셋시각만 압축 표시',
    builtin: true,
    barMode: 'left',
    items: [
      { text: '$(aiusage-claude) {claude.weekly.leftPill} {claude.weekly.left}%({claude.weekly.resetAt})', color: '#d98e1f' },
      { text: '$(aiusage-codex) {codex.5h.leftPill} {codex.5h.left}%({codex.5h.resetAt})', color: '#10b981' },
      { text: '$(aiusage-gemini) {gemini.5h.leftPill} {gemini.5h.left}%({gemini.5h.resetAt})', color: '#a78bfa' },
    ],
  },
  {
    id: 'classic-used',
    name: '클래식 (5h + 주간 사용 막대)',
    description: 'Claude · GPT · Gemini 5h·주간 사용 막대와 사용률 (6칸)',
    builtin: true,
    barMode: 'used',
    items: [
      { text: 'Claude {claude.5h.pill} {claude.5h.used}%', color: '#4f9cf9' },
      { text: '{claude.weekly.pill} {claude.weekly.used}%', color: '#d98e1f' },
      { text: 'GPT {codex.5h.pill} {codex.5h.used}%', color: '#4f9cf9' },
      { text: '{codex.weekly.pill} {codex.weekly.used}%', color: '#d98e1f' },
      { text: 'Gemini {gemini.5h.pill} {gemini.5h.used}%', color: '#4f9cf9' },
      { text: '{gemini.weekly.pill} {gemini.weekly.used}%', color: '#d98e1f' },
    ],
  },
  {
    id: 'icon-used-compact',
    name: '아이콘 사용 막대 (초간결)',
    description: '에이전트 아이콘 + 5시간 사용 막대와 사용률만 깔끔하게 표시',
    builtin: true,
    barMode: 'used',
    items: [
      { text: '$(aiusage-claude) {claude.5h.pill} {claude.5h.used}%', color: '#d98e1f' },
      { text: '$(aiusage-codex) {codex.5h.pill} {codex.5h.used}%', color: '#10b981' },
      { text: '$(aiusage-gemini) {gemini.5h.pill} {gemini.5h.used}%', color: '#a78bfa' },
    ],
  },
  {
    id: 'left-reset',
    name: '잔여 막대 (5h + 리셋시각)',
    description: '세 도구 5시간 남은 막대, 남은 %, 리셋 시각 표시',
    builtin: true,
    barMode: 'left',
    items: [
      { text: 'Claude(5h) {claude.5h.leftPill} {claude.5h.left}%({claude.5h.resetAt})', color: '#d98e1f' },
      { text: 'GPT(5h) {codex.5h.leftPill} {codex.5h.left}%({codex.5h.resetAt})', color: '#10b981' },
      { text: 'Gemini(5h) {gemini.5h.leftPill} {gemini.5h.left}%({gemini.5h.resetAt})', color: '#a78bfa' },
    ],
  },
  {
    id: 'left-weekly',
    name: '잔여 막대 (주간 + 리셋)',
    description: '세 도구 주간 남은 막대, 남은 %, 리셋 시각 표시',
    builtin: true,
    barMode: 'left',
    items: [
      { text: 'Claude(Week) {claude.weekly.leftPill} {claude.weekly.left}%({claude.weekly.resetAt})', color: '#d98e1f' },
      { text: 'GPT(Week) {codex.weekly.leftPill} {codex.weekly.left}%({codex.weekly.resetAt})', color: '#10b981' },
      { text: 'Gemini(Week) {gemini.weekly.leftPill} {gemini.weekly.left}%({gemini.weekly.resetAt})', color: '#a78bfa' },
    ],
  },
  {
    id: 'left-full',
    name: '잔여 막대 (5h + 주간 전체)',
    description: 'Claude · GPT · Gemini 의 5h와 주간 모두 남은 한도 막대로 표시',
    builtin: true,
    barMode: 'left',
    items: [
      { text: 'Claude(5h) {claude.5h.leftPill} {claude.5h.left}%', color: '#f59e0b' },
      { text: '(W) {claude.weekly.leftPill} {claude.weekly.left}%', color: '#d98e1f' },
      { text: 'GPT(5h) {codex.5h.leftPill} {codex.5h.left}%', color: '#10b981' },
      { text: '(W) {codex.weekly.leftPill} {codex.weekly.left}%', color: '#059669' },
      { text: 'Gemini(5h) {gemini.5h.leftPill} {gemini.5h.left}%', color: '#a78bfa' },
      { text: '(W) {gemini.weekly.leftPill} {gemini.weekly.left}%', color: '#8b5cf6' },
    ],
  },
  {
    id: 'all-left-bars',
    name: '잔여 막대 (3P 포함)',
    description: 'Claude(Week) · GPT(5h) · Gemini(5h) · 3P(5h) 남은 한도 막대',
    builtin: true,
    barMode: 'left',
    items: [
      { text: '$(aiusage-claude) Claude(Week) {claude.weekly.leftPill} {claude.weekly.left}%({claude.weekly.resetAt})', color: '#d98e1f' },
      { text: '$(aiusage-codex) GPT(5h) {codex.5h.leftPill} {codex.5h.left}%', color: '#10b981' },
      { text: '$(aiusage-gemini) Gemini(5h) {gemini.5h.leftPill} {gemini.5h.left}%', color: '#a78bfa' },
      { text: '$(aiusage-agy3p) 3P(5h) {agy3p.5h.leftPill} {agy3p.5h.left}%', color: '#38bdf8' },
    ],
  },
  {
    id: 'remaining',
    name: '남은 한도 + 남은시간 (텍스트)',
    description: '막대 없이 남은 %와 리셋까지 남은 시간만 간결하게 표시',
    builtin: true,
    barMode: 'left',
    items: [
      { text: 'Claude {claude.5h.left}% ({claude.5h.reset})', color: '#d98e1f' },
      { text: 'GPT {codex.5h.left}% ({codex.5h.reset})', color: '#10b981' },
      { text: 'Gemini {gemini.5h.left}% ({gemini.5h.reset})', color: '#a78bfa' },
    ],
  },
  {
    id: 'minimal',
    name: '미니멀 (5h 사용 막대)',
    description: '세 도구의 5시간 사용 막대와 사용률만 간결하게 표시',
    builtin: true,
    barMode: 'used',
    items: [
      { text: 'C {claude.5h.pill} {claude.5h.used}%', color: '#4f9cf9' },
      { text: 'G {codex.5h.pill} {codex.5h.used}%', color: '#10b981' },
      { text: 'Gem {gemini.5h.pill} {gemini.5h.used}%', color: '#a78bfa' },
    ],
  },
  {
    id: 'compact',
    name: '컴팩트 (숫자만)',
    description: '도구별 5h/주간 사용률을 한 칸에 압축 표시',
    builtin: true,
    barMode: 'used',
    items: [
      { text: 'C {claude.5h.used}/{claude.weekly.used}%', color: '#4f9cf9' },
      { text: 'G {codex.5h.used}/{codex.weekly.used}%', color: '#10b981' },
      { text: 'Gem {gemini.5h.used}/{gemini.weekly.used}%', color: '#a78bfa' },
    ],
  },
  {
    id: 'all-bars',
    name: '전체 도구 (사용 막대, 3P 포함)',
    description: 'Claude · GPT · Gemini · Antigravity 3P 모두 사용 막대로 표시',
    builtin: true,
    barMode: 'used',
    items: [
      { text: 'Claude {claude.5h.pill} {claude.5h.used}%', color: '#4f9cf9' },
      { text: '{claude.weekly.pill} {claude.weekly.used}%', color: '#d98e1f' },
      { text: 'GPT {codex.5h.pill} {codex.5h.used}%', color: '#4f9cf9' },
      { text: '{codex.weekly.pill} {codex.weekly.used}%', color: '#d98e1f' },
      { text: 'Gemini {gemini.5h.pill} {gemini.5h.used}%', color: '#4f9cf9' },
      { text: '{gemini.weekly.pill} {gemini.weekly.used}%', color: '#d98e1f' },
      { text: '3P {agy3p.5h.pill} {agy3p.5h.used}%', color: '#a78bfa' },
      { text: '{agy3p.weekly.pill} {agy3p.weekly.used}%', color: '#d98e1f' },
    ],
  },
];

const BUILTIN_IDS = new Set(BUILTIN_PROFILES.map((p) => p.id));

// 프로필이 함께 바꾸는 표시 설정과, 프로필에 값이 없을 때 쓰는 기본값(package.json 기본값과 같아야 한다).
// 프로필을 전환하면 프로필에 없는 키도 이 기본값으로 되돌려, 이전 프로필의 tooltip: "rings" 같은 값이 남지 않게 한다.
const PROFILE_SETTING_DEFAULTS = Object.freeze({
  alignment: 'left',
  highlight: 'background',
  warnAt: 70,
  dangerAt: 90,
  tooltip: 'bars',
  barMode: 'left',
});
const PROFILE_SETTING_KEYS = Object.keys(PROFILE_SETTING_DEFAULTS);

// 프로필이 적용하는 설정 전체(빠진 키는 기본값).
function profileSettings(profile) {
  const out = {};
  for (const key of PROFILE_SETTING_KEYS) {
    out[key] = profile && profile[key] !== undefined ? profile[key] : PROFILE_SETTING_DEFAULTS[key];
  }
  return out;
}

function settingsMatch(profile, current) {
  if (!current || typeof current !== 'object') return true;
  const expected = profileSettings(profile);
  for (const key of PROFILE_SETTING_KEYS) {
    const cur = current[key] === undefined ? PROFILE_SETTING_DEFAULTS[key] : current[key];
    if (typeof expected[key] === 'number' ? Number(cur) !== expected[key] : cur !== expected[key]) return false;
  }
  return true;
}

function normalizeItem(entry) {
  if (typeof entry === 'string') {
    const text = entry.trim();
    return text ? { text: entry, color: null } : null;
  }
  if (entry && typeof entry.text === 'string' && entry.text.trim()) {
    const color = typeof entry.color === 'string' && entry.color.trim() ? entry.color.trim() : null;
    return { text: entry.text, color };
  }
  return null;
}

function normalizeItems(raw) {
  const out = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    const item = normalizeItem(entry);
    if (item) out.push(item);
  }
  return out;
}

// VS Code 설정(aiUsage.items)에 저장하기 좋은 깔끔한 형태로 변환한다.
function serializeItems(items) {
  return normalizeItems(items).map((item) => (item.color ? { text: item.text, color: item.color } : item.text));
}

function itemsEqual(a, b) {
  const na = normalizeItems(a);
  const nb = normalizeItems(b);
  if (na.length !== nb.length) return false;
  for (let i = 0; i < na.length; i++) {
    if (na[i].text !== nb[i].text || (na[i].color || null) !== (nb[i].color || null)) return false;
  }
  return true;
}

function slugifyProfileId(name, existingIds = new Set()) {
  const base =
    String(name || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9가-힣_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'custom';
  let id = BUILTIN_IDS.has(base) ? `custom-${base}` : base;
  let seq = 2;
  while (existingIds.has(id) || BUILTIN_IDS.has(id)) {
    id = `${base}-${seq++}`;
  }
  return id;
}

const PROFILE_I18N_EN = {
  default: { name: 'Default (Icon + Remaining + Reset)', description: 'Claude(Weekly) · GPT(5h) · Gemini(5h) icon, remaining bar, %, and reset time' },
  'rings-focus': { name: 'QuotaRings (Icon + Ring + Reset)', description: 'Compact donut rings, remaining %, reset clock, and ring tooltips' },
  'rings-compact': { name: 'QuotaRings Compact (Icon + Ring)', description: 'Ultra-compact agent icon + donut ring + remaining %' },
  'icon-left-compact': { name: 'Icon Remaining Bars (Compact)', description: 'Agent icons + remaining bars, %, and reset time (no labels)' },
  'classic-used': { name: 'Classic (5h + Weekly Used Bars)', description: 'Claude · GPT · Gemini 5h & weekly usage bars (6 items)' },
  'icon-used-compact': { name: 'Icon Used Bars (Compact)', description: 'Agent icons + 5h usage bars and % only' },
  'left-reset': { name: 'Remaining Bars (5h + Reset Time)', description: '5h remaining bars, %, and reset times for all 3 tools' },
  'left-weekly': { name: 'Remaining Bars (Weekly + Reset)', description: 'Weekly remaining bars, %, and reset times' },
  'left-full': { name: 'Remaining Bars (5h + Weekly)', description: 'All 5h and weekly windows with remaining bars' },
  'all-left-bars': { name: 'Remaining Bars (incl. 3P)', description: 'Claude(Week) · GPT(5h) · Gemini(5h) · 3P(5h) remaining bars' },
  remaining: { name: 'Remaining % + Countdown (Text)', description: 'Compact text-only remaining % and countdown' },
  minimal: { name: 'Minimal (5h Used Bars)', description: 'Compact 5h usage bars for Claude · GPT · Gemini' },
  compact: { name: 'Compact (Numbers Only)', description: '5h/weekly usage % combined per provider' },
  'all-bars': { name: 'All Tools (Used Bars, incl. 3P)', description: 'Claude · GPT · Gemini · Antigravity 3P usage bars' },
};

// 내장 프리셋과 사용자 저장 프로필(aiUsage.profiles)을 합쳐 목록으로 돌려준다.
function listProfiles(customMap, lang = 'ko') {
  const list = BUILTIN_PROFILES.map((p) => {
    const en = lang === 'en' && PROFILE_I18N_EN[p.id];
    return {
      ...p,
      name: en ? en.name : p.name,
      description: en ? en.description : p.description,
      items: normalizeItems(p.items),
    };
  });
  if (customMap && typeof customMap === 'object') {
    for (const [id, raw] of Object.entries(customMap)) {
      if (!raw || typeof raw !== 'object' || BUILTIN_IDS.has(id)) continue;
      const items = normalizeItems(raw.items);
      if (!items.length) continue;
      const profile = {
        id,
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id,
        description: typeof raw.description === 'string' ? raw.description.trim() : '',
        builtin: false,
        items,
      };
      if (raw.alignment === 'left' || raw.alignment === 'right') profile.alignment = raw.alignment;
      if (raw.highlight === 'background' || raw.highlight === 'text' || raw.highlight === 'off') profile.highlight = raw.highlight;
      if (typeof raw.warnAt === 'number' && Number.isFinite(raw.warnAt)) profile.warnAt = raw.warnAt;
      if (typeof raw.dangerAt === 'number' && Number.isFinite(raw.dangerAt)) profile.dangerAt = raw.dangerAt;
      if (raw.tooltip === 'bars' || raw.tooltip === 'rings' || raw.tooltip === 'table') profile.tooltip = raw.tooltip;
      if (raw.barMode === 'used' || raw.barMode === 'left') profile.barMode = raw.barMode;
      list.push(profile);
    }
  }
  return list;
}

// 현재 상태바 items(와 currentSettings 가 주어지면 표시 설정까지)가 어떤 프로필과 일치하는지 판별한다.
function resolveActiveProfile(activeId, currentItems, customMap, lang = 'ko', currentSettings = null) {
  const profiles = listProfiles(customMap, lang);
  const byId = activeId ? profiles.find((p) => p.id === activeId) : null;
  if (byId) {
    return {
      profile: byId,
      matched: itemsEqual(byId.items, currentItems) && settingsMatch(byId, currentSettings),
    };
  }
  const sameItems = profiles.filter((p) => itemsEqual(p.items, currentItems));
  const exact = sameItems.find((p) => settingsMatch(p, currentSettings));
  if (exact) return { profile: exact, matched: true };
  if (sameItems.length) return { profile: sameItems[0], matched: false };
  return { profile: null, matched: false };
}

function isBuiltinId(id) {
  return BUILTIN_IDS.has(id);
}

module.exports = {
  BUILTIN_PROFILES,
  PROFILE_SETTING_DEFAULTS,
  PROFILE_SETTING_KEYS,
  profileSettings,
  settingsMatch,
  normalizeItem,
  normalizeItems,
  serializeItems,
  itemsEqual,
  slugifyProfileId,
  listProfiles,
  resolveActiveProfile,
  isBuiltinId,
};
