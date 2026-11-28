/**
 * 两层分类字典：大分类 → 小分类。
 *
 * 结构：
 *   大分类 1 电影      小分类 101 动作片 / 102 喜剧片 / …
 *   大分类 4 动漫      小分类 401 国产动漫 / 402 日韩动漫 / 406 AI漫剧 / …
 *
 * 规则：
 *  - id 规则固定：大分类 1–10；小分类 = 大分类 id × 100 + 序号（101、401…）。
 *  - 源站栏目名归到「小分类」；只有源站给的是大类词（电影/动漫/电视剧…）时，归到大分类本身（sub_id = 0）。
 *  - 明确不要「其他 / 未分类」：预告、资讯、影视解说、短片这类无归属栏目不进任何分类，
 *    但仍记录在 source_categories（excluded = 1），只为让 type_id 能反查成名字。
 *  - 新增分类只能往后追加，不能复用旧 id。
 */

export const BIG_CATEGORIES = [
  { id: 1, name: '电影', slug: 'movie' },
  { id: 2, name: '电视剧', slug: 'tv' },
  { id: 3, name: '短剧', slug: 'short' },
  { id: 4, name: '动漫', slug: 'anime' },
  { id: 5, name: '综艺', slug: 'variety' },
  { id: 6, name: '纪录片', slug: 'documentary' },
  { id: 7, name: '体育', slug: 'sports' },
  { id: 8, name: '伦理', slug: 'ethics' },
  { id: 9, name: '写真', slug: 'gravure' },
  { id: 10, name: '音乐', slug: 'music' },
];

/** 小分类：id = 大类*100 + 序号 */
export const SUB_CATEGORIES = [
  // 1 电影
  { id: 101, big: 1, name: '动作片', slug: 'action', aliases: ['动作', '动作片', '功夫片', '武侠动作', '动作电影', '武打片'] },
  { id: 102, big: 1, name: '喜剧片', slug: 'comedy', aliases: ['喜剧', '喜剧片', '搞笑片', '爆笑'] },
  { id: 103, big: 1, name: '爱情片', slug: 'romance', aliases: ['爱情', '爱情片', '言情片', '爱情电影'] },
  { id: 104, big: 1, name: '科幻片', slug: 'sci-fi', aliases: ['科幻', '科幻片', '未来片', '科幻电影'] },
  { id: 105, big: 1, name: '恐怖片', slug: 'horror', aliases: ['恐怖', '恐怖片', '惊悚恐怖', '恐怖电影'] },
  { id: 106, big: 1, name: '剧情片', slug: 'drama', aliases: ['剧情', '剧情片', '剧情电影'] },
  { id: 107, big: 1, name: '战争片', slug: 'war', aliases: ['战争', '战争片', '战争电影'] },
  { id: 108, big: 1, name: '悬疑片', slug: 'suspense', aliases: ['悬疑', '悬疑片', '推理片', '悬疑电影'] },
  { id: 109, big: 1, name: '犯罪片', slug: 'crime', aliases: ['犯罪', '犯罪片', '警匪片'] },
  { id: 110, big: 1, name: '冒险片', slug: 'adventure', aliases: ['冒险', '冒险片'] },
  { id: 111, big: 1, name: '奇幻片', slug: 'fantasy', aliases: ['奇幻', '奇幻片', '魔幻片'] },
  { id: 112, big: 1, name: '动画电影', slug: 'animated-movie', aliases: ['动画', '动画片', '动画电影', '动漫电影', '动画大电影'] },
  { id: 113, big: 1, name: '惊悚片', slug: 'thriller', aliases: ['惊悚', '惊悚片'] },
  { id: 114, big: 1, name: '灾难片', slug: 'disaster', aliases: ['灾难', '灾难片'] },
  { id: 115, big: 1, name: '家庭片', slug: 'family', aliases: ['家庭', '家庭片', '家庭篇'] },
  { id: 116, big: 1, name: '历史片', slug: 'history', aliases: ['历史', '历史片', '历史电影'] },
  { id: 117, big: 1, name: '儿童片', slug: 'kids', aliases: ['儿童', '儿童片', '儿童儿歌', '儿歌'] },
  { id: 118, big: 1, name: '武侠片', slug: 'martial', aliases: ['武侠', '武侠片', '功夫'] },
  { id: 119, big: 1, name: '古装片', slug: 'costume', aliases: ['古装', '古装片', '古装电影'] },
  { id: 120, big: 1, name: '同性片', slug: 'lgbt', aliases: ['同性', '同性片', 'LGBT', '同志片'] },
  { id: 121, big: 1, name: '西部片', slug: 'western', aliases: ['西部', '西部片'] },

  // 2 电视剧
  { id: 201, big: 2, name: '国产剧', slug: 'cn-tv', aliases: ['国产剧', '国产电视剧', '大陆剧', '内地剧'] },
  { id: 202, big: 2, name: '港台剧', slug: 'hk-tw-tv', aliases: ['港台剧', '港剧', '香港剧', '台剧', '台湾剧', '港澳剧'] },
  { id: 203, big: 2, name: '日韩剧', slug: 'jp-kr-tv', aliases: ['日韩剧', '日剧', '韩剧', '日本剧', '韩国剧'] },
  { id: 204, big: 2, name: '欧美剧', slug: 'us-eu-tv', aliases: ['欧美剧', '美剧', '英剧', 'Netflix自制剧', 'Netflix'] },
  { id: 205, big: 2, name: '海外剧', slug: 'overseas-tv', aliases: ['海外剧', '泰剧', '泰国剧', '马泰剧', '越南剧', '印度剧', '其他剧'] },

  // 3 短剧（各站按题材拆得很碎）
  { id: 301, big: 3, name: '女频恋爱', slug: 'short-romance', aliases: ['女频恋爱', '恋爱短剧', '甜宠剧', '甜宠'] },
  { id: 302, big: 3, name: '言情总裁', slug: 'short-ceo', aliases: ['言情总裁', '总裁剧'] },
  { id: 303, big: 3, name: '重生民国', slug: 'short-rebirth', aliases: ['重生民国', '重生剧'] },
  { id: 304, big: 3, name: '年代穿越', slug: 'short-time', aliases: ['年代穿越', '穿越年代', '穿越剧'] },
  { id: 305, big: 3, name: '现代都市', slug: 'short-urban', aliases: ['现代都市', '短剧现代都市', '都市剧'] },
  { id: 306, big: 3, name: '反转爽剧', slug: 'short-reversal', aliases: ['反转爽剧', '短剧反转爽剧', '爽剧', '逆袭', '成长逆袭', '短剧成长逆袭'] },
  { id: 307, big: 3, name: '古装仙侠', slug: 'short-costume', aliases: ['古装仙侠', '短剧古装仙侠', '仙侠'] },
  { id: 308, big: 3, name: '脑洞悬疑', slug: 'short-brain', aliases: ['脑洞悬疑', '短剧脑洞悬疑', '脑洞'] },
  { id: 309, big: 3, name: '战神', slug: 'short-god', aliases: ['战神'] },
  { id: 310, big: 3, name: '豪门', slug: 'short-rich', aliases: ['豪门', '豪门恩怨'] },
  { id: 311, big: 3, name: '宫斗', slug: 'short-palace', aliases: ['宫斗'] },
  { id: 312, big: 3, name: '权谋', slug: 'short-strategy', aliases: ['权谋'] },
  { id: 313, big: 3, name: '女性成长', slug: 'short-women', aliases: ['女性成长'] },
  { id: 314, big: 3, name: '刑侦', slug: 'short-detective', aliases: ['刑侦'] },
  { id: 315, big: 3, name: '商战', slug: 'short-biz', aliases: ['商战'] },
  { id: 316, big: 3, name: '求生', slug: 'short-survival', aliases: ['求生'] },
  { id: 317, big: 3, name: '玄幻', slug: 'short-xuanhuan', aliases: ['玄幻'] },
  { id: 318, big: 3, name: '赘婿', slug: 'short-son', aliases: ['赘婿'] },
  { id: 319, big: 3, name: '擦边短剧', slug: 'short-edge', aliases: ['擦边短剧', '擦边剧', '擦边'] },

  // 4 动漫
  { id: 401, big: 4, name: '国产动漫', slug: 'anime-cn', aliases: ['国产动漫', '国漫', '中国动漫', '国产动画'] },
  { id: 402, big: 4, name: '日韩动漫', slug: 'anime-jpkr', aliases: ['日韩动漫', '日本动漫', '日漫', '韩国动漫', '韩漫', '番剧'] },
  { id: 403, big: 4, name: '欧美动漫', slug: 'anime-eu', aliases: ['欧美动漫', '欧美动画', '美漫'] },
  { id: 404, big: 4, name: '港台动漫', slug: 'anime-hktw', aliases: ['港台动漫', '香港动漫', '台湾动漫'] },
  { id: 405, big: 4, name: '海外动漫', slug: 'anime-overseas', aliases: ['海外动漫'] },
  { id: 406, big: 4, name: 'AI漫剧', slug: 'anime-ai', aliases: ['AI漫剧', 'ai漫剧', 'AI动漫'] },
  { id: 407, big: 4, name: '动态漫', slug: 'anime-dynamic', aliases: ['动态漫', '漫剧', '有声漫剧'] },
  { id: 408, big: 4, name: '有声动漫', slug: 'anime-audio', aliases: ['有声动漫', '有声动画'] },
  { id: 409, big: 4, name: '动漫电影', slug: 'anime-movie', aliases: ['动漫电影', '动漫片', '剧场版'] },
  { id: 410, big: 4, name: '里番', slug: 'anime-r18', aliases: ['里番', '里番动漫', '里番动画'] },

  // 5 综艺
  { id: 501, big: 5, name: '大陆综艺', slug: 'variety-cn', aliases: ['大陆综艺', '国产综艺', '内地综艺'] },
  { id: 502, big: 5, name: '日韩综艺', slug: 'variety-jpkr', aliases: ['日韩综艺', '日本综艺', '韩国综艺'] },
  { id: 503, big: 5, name: '港台综艺', slug: 'variety-hktw', aliases: ['港台综艺', '香港综艺', '台湾综艺'] },
  { id: 504, big: 5, name: '欧美综艺', slug: 'variety-eu', aliases: ['欧美综艺', '美国综艺'] },
  { id: 505, big: 5, name: '海外综艺', slug: 'variety-overseas', aliases: ['海外综艺', '其他综艺'] },
  { id: 506, big: 5, name: '真人秀', slug: 'variety-reality', aliases: ['真人秀', '综艺真人秀'] },

  // 6 纪录片
  { id: 601, big: 6, name: '纪录片', slug: 'documentary', aliases: ['纪录片', '记录片', '纪实', '纪实片'] },

  // 7 体育
  { id: 701, big: 7, name: '篮球', slug: 'basketball', aliases: ['篮球', 'NBA', 'CBA'] },
  { id: 702, big: 7, name: '足球', slug: 'football', aliases: ['足球', '英超', '西甲', '意甲'] },
  { id: 703, big: 7, name: '台球斯诺克', slug: 'billiards', aliases: ['台球', '斯诺克', '桌球'] },
  { id: 704, big: 7, name: '其他赛事', slug: 'sports-other', aliases: ['体育', '体育赛事', '其他赛事', '赛事'] },

  // 8 伦理
  { id: 801, big: 8, name: '港台三级', slug: 'ethics-hktw', aliases: ['港台三级', '三级片', '香港伦理', '台湾伦理', '港台伦理'] },
  { id: 802, big: 8, name: '韩国伦理', slug: 'ethics-kr', aliases: ['韩国伦理', '韩伦理'] },
  { id: 803, big: 8, name: '日本伦理', slug: 'ethics-jp', aliases: ['日本伦理', '日伦理'] },
  { id: 804, big: 8, name: '西方伦理', slug: 'ethics-west', aliases: ['西方伦理', '欧美伦理', '欧美三级'] },
  { id: 805, big: 8, name: '伦理片', slug: 'ethics', aliases: ['伦理', '伦理片', '伦理电影', '伦理剧', '成人', '成人片', '情色片'] },

  // 9 写真
  { id: 901, big: 9, name: '写真', slug: 'gravure', aliases: ['写真', '美女写真', '写真热舞', '美女'] },
  { id: 902, big: 9, name: '热舞', slug: 'dance', aliases: ['热舞', '福利', '福利写真', '舞蹈'] },

  // 10 音乐
  { id: 1001, big: 10, name: '演唱会', slug: 'concert', aliases: ['演唱会', '音乐现场', '音乐会'] },
  { id: 1002, big: 10, name: '音乐片', slug: 'music', aliases: ['音乐', '音乐片', '歌舞片'] },
];

/** 只表示「大类」的词：源站只给这类词时，归到大分类本身（sub_id = 0） */
const BIG_WORDS = {
  电影: 1, 影片: 1, 电影片: 1, 邵氏电影: 1, '4K电影': 1, 老电影: 1,
  电视剧: 2, 连续剧: 2, 剧集: 2,
  短剧: 3, 微短剧: 3, 竖屏剧: 3, 短剧大全: 3,
  动漫: 4, 动画剧: 4, 卡通: 4,
  综艺: 5, 综艺节目: 5, 综艺片: 5,
  纪录片: 6,
  伦理: 8,
  写真: 9,
};

/** 明确不归任何分类（记录原始名，但不入库分类） */
const EXCLUDED_WORDS = [
  '预告片', '预告', '预告解说', '预告资讯', '资讯', '新闻资讯', '影视资讯', '明星资讯',
  '影视解说', '解说', '短片', '科普学习', '两性课堂', '汽车', '搞笑', '影视', '其他', '其它',
  '未分类', '未知', '推荐', '专题',
];

const BIG_BY_ID = new Map(BIG_CATEGORIES.map((c) => [c.id, c]));
const SUB_BY_ID = new Map(SUB_CATEGORIES.map((c) => [c.id, c]));

const ALIASES = new Map();
for (const sub of SUB_CATEGORIES) {
  for (const a of sub.aliases) ALIASES.set(a, sub.id);
}
const SORTED_KEYS = [...ALIASES.keys()].sort((a, b) => b.length - a.length);
const SORTED_BIG = Object.keys(BIG_WORDS).sort((a, b) => b.length - a.length);
const EXCLUDED_SET = new Set(EXCLUDED_WORDS);

/** 去空白、括号、连接符等噪音 */
export function clean(raw) {
  return String(raw || '')
    .replace(/\s+/g, '')
    .replace(/[（(].*?[)）]/g, '')
    .replace(/[·\-_]/g, '')
    .trim();
}

/** 单段 → {sub} / {big} / {excluded} / null */
function resolveOne(raw) {
  const s = clean(raw);
  if (!s) return null;
  if (EXCLUDED_SET.has(s)) return { excluded: true };

  const alias = ALIASES.get(s);
  if (alias) return { sub: alias };

  // 尾缀剥离：动作电影 → 动作，言情剧场 → 言情
  const stripped = s.replace(/(电影|片|剧|电视剧|连续剧|剧场|节目)$/, '');
  if (stripped && stripped !== s) {
    if (EXCLUDED_SET.has(stripped)) return { excluded: true };
    const a2 = ALIASES.get(stripped);
    if (a2) return { sub: a2 };
    if (BIG_WORDS[stripped]) return { big: BIG_WORDS[stripped] };
  }

  if (BIG_WORDS[s]) return { big: BIG_WORDS[s] };

  // 包含匹配（长词优先）
  for (const k of SORTED_KEYS) {
    if (s.includes(k)) return { sub: ALIASES.get(k) };
  }
  for (const k of SORTED_BIG) {
    if (s.includes(k)) return { big: BIG_WORDS[k] };
  }
  return null;
}

/**
 * 源站分类名 → 两层分类。
 * @returns {{big_id:number, big_name:string, sub_id:number, sub_name:string} | null}
 *          返回 null 表示该栏目不归任何分类（预告/资讯/其他这类）。
 */
export function resolveCategory(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return null;

  const parts = text.split(/[/\\,、|;；]+/).map((t) => t.trim()).filter(Boolean);
  let firstSub = 0;
  let firstBig = 0;

  for (const p of parts) {
    const hit = resolveOne(p);
    if (!hit || hit.excluded) continue;
    if (hit.sub && !firstSub) firstSub = hit.sub;
    if (hit.big && !firstBig) firstBig = hit.big;
  }

  // 整串再试（"动作喜剧"这类连写）
  if (!firstSub && !firstBig) {
    const whole = resolveOne(text);
    if (whole && !whole.excluded) {
      if (whole.sub) firstSub = whole.sub;
      if (whole.big) firstBig = whole.big;
    }
  }

  if (firstSub) {
    const sub = SUB_BY_ID.get(firstSub);
    const big = BIG_BY_ID.get(sub.big);
    return { big_id: big.id, big_name: big.name, sub_id: sub.id, sub_name: sub.name };
  }
  if (firstBig) {
    const big = BIG_BY_ID.get(firstBig);
    return { big_id: big.id, big_name: big.name, sub_id: 0, sub_name: '' };
  }
  return null;
}

/** 建表用的两层种子行：[id, parent_id, name, slug, sort_order] */
export function categoryRows() {
  const rows = [];
  BIG_CATEGORIES.forEach((b, i) => rows.push([b.id, 0, b.name, b.slug, i + 1]));
  const perBig = new Map();
  for (const s of SUB_CATEGORIES) {
    const n = (perBig.get(s.big) || 0) + 1;
    perBig.set(s.big, n);
    rows.push([s.id, s.big, s.name, s.slug, n]);
  }
  return rows;
}

/** 给导出/展示用：大分类及其小分类 */
export function categoryTree() {
  return BIG_CATEGORIES.map((b) => ({
    ...b,
    children: SUB_CATEGORIES.filter((s) => s.big === b.id).map((s) => ({ id: s.id, name: s.name, slug: s.slug })),
  }));
}
