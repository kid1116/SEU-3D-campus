export interface SearchableItem {
  id: string;
  name: string;
  aliases?: string[];
  category?: string;
  isMajor?: boolean;
}

const GATE_CANONICAL_RE = /^(?:东南大学)?(?:九龙湖(?:校区)?)?(东北门|东门|南门|西门|北门)$/;

const GATE_KEY_BY_DIR: Record<string, string> = {
  东门: 'gate:east',
  南门: 'gate:south',
  西门: 'gate:west',
  北门: 'gate:north',
  东北门: 'gate:northeast',
};

const BUILTIN_ALIASES: Record<string, string[]> = {
  九龙湖校区东门: ['东门', '东南大学东门', '东南大学九龙湖校区东门', '九龙湖东门'],
  九龙湖校区南门: ['南门', '东南大学南门', '东南大学九龙湖校区南门', '九龙湖南门'],
  九龙湖校区北门: ['北门', '东南大学北门', '东南大学九龙湖校区北门', '九龙湖北门'],
  九龙湖校区西门: ['西门', '东南大学西门', '东南大学九龙湖校区西门', '九龙湖西门'],
  九龙湖校区东北门: ['东北门', '东南大学东北门', '东南大学九龙湖校区东北门', '九龙湖东北门'],
  李文正图书馆: ['图书馆', '东南大学图书馆', '九龙湖图书馆'],
  九龙湖体育馆: ['体育馆', '东南大学体育馆'],
  '地铁3号线·东大九龙湖校区站': ['3号线', '地铁3号线', '东大九龙湖校区站', '九龙湖校区站'],
  '地铁5号线·九龙湖南站': ['5号线', '地铁5号线', '九龙湖南站'],
};

export function normalizeQuery(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, '');
}

/**
 * 若名称指向九龙湖五座标准校门之一，返回统一的规范校门键（如 gate:east），否则返回 null。
 */
export function getCanonicalGateKey(name: string): string | null {
  const cleaned = name.trim().replace(/\s+/g, '');
  const m = cleaned.match(GATE_CANONICAL_RE);
  if (!m) return null;
  return GATE_KEY_BY_DIR[m[1]] ?? null;
}

export function getBuiltinAliases(name: string): string[] {
  const trimmed = name.trim();
  const list = BUILTIN_ALIASES[trimmed] ? [...BUILTIN_ALIASES[trimmed]] : [];
  const gateKey = getCanonicalGateKey(trimmed);
  if (gateKey) {
    const dir = Object.entries(GATE_KEY_BY_DIR).find(([, k]) => k === gateKey)?.[0];
    if (dir) {
      for (const alias of [dir, `东南大学${dir}`, `九龙湖${dir}`, `九龙湖校区${dir}`, `东南大学九龙湖校区${dir}`]) {
        if (alias !== trimmed && !list.includes(alias)) list.push(alias);
      }
    }
  }
  return list;
}

function categoryBonus(item: SearchableItem): number {
  const cat = (item.category || '').trim();
  if (cat === '校门' || cat === 'gate') return 70;
  if (cat === '地铁' || cat === '地铁站' || cat === 'metro') return 65;
  if (cat === '地标' || item.isMajor) return 50;
  return 0;
}

function isSubsequence(needle: string, haystack: string): boolean {
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi += 1) {
    if (haystack[hi] === needle[ni]) ni += 1;
  }
  return ni === needle.length;
}

/**
 * 综合评分：精确匹配 > 别名精确匹配 > 地标优先前后缀匹配 > 包含匹配 > 模糊子序列匹配。
 * 未命中返回 0。
 */
export function scoreSearchMatch(item: SearchableItem, rawQuery: string): number {
  const q = normalizeQuery(rawQuery);
  if (!q) return 0;

  const name = normalizeQuery(item.name);
  const id = normalizeQuery(item.id);
  const aliases = (item.aliases ?? []).map(normalizeQuery).filter(Boolean);
  const catBonus = categoryBonus(item);
  const lenPenalty = Math.min(item.name.length, 40) * 0.5;

  // 1. 精确匹配
  if (name === q || id === q) {
    return 1000 + catBonus;
  }

  // 2. 别名精确匹配
  if (aliases.some((a) => a === q)) {
    return 850 + catBonus - lenPenalty * 0.2;
  }

  // 3. 地标/名称前缀或后缀匹配（如「九龙湖校区东门」后缀命中「东门」）
  if (name.startsWith(q) || name.endsWith(q)) {
    return 650 + catBonus - lenPenalty;
  }
  if (aliases.some((a) => a.startsWith(q) || a.endsWith(q))) {
    return 600 + catBonus - lenPenalty;
  }

  // 4. 包含匹配（地标优先 + 更短名称优先）
  if (name.includes(q)) {
    return 420 + catBonus - lenPenalty;
  }
  if (aliases.some((a) => a.includes(q))) {
    return 380 + catBonus - lenPenalty;
  }

  // 5. 模糊子序列匹配
  if (q.length >= 2 && (isSubsequence(q, name) || aliases.some((a) => isSubsequence(q, a)))) {
    return 200 + catBonus - lenPenalty;
  }

  return 0;
}

/** 查询本身就是五座标准校门的短名时，只保留对应校门，避免「东门」带出快递点或其他校门 */
function isRequestedGate(item: SearchableItem, query: string): boolean {
  const key = GATE_KEY_BY_DIR[query];
  if (!key) return true;
  if (getCanonicalGateKey(item.name) === key) return true;
  return (item.aliases ?? []).some((alias) => getCanonicalGateKey(alias) === key);
}

export function rankSearchCandidates<T extends SearchableItem>(items: T[], query: string): T[] {
  const q = normalizeQuery(query);
  if (!q) return [...items];

  const scored: Array<{ item: T; score: number }> = [];
  for (const item of items) {
    if (!isRequestedGate(item, q)) continue;
    const score = scoreSearchMatch(item, q);
    if (score > 0) {
      scored.push({ item, score });
    }
  }
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.item.name.localeCompare(b.item.name, 'zh-CN');
  });
  return scored.map((s) => s.item);
}

export function findBestMatch<T extends SearchableItem>(items: T[], query: string): T | null {
  const ranked = rankSearchCandidates(items, query);
  return ranked.length > 0 ? ranked[0] : null;
}
