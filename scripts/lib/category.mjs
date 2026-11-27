/**
 * 固定分类字典。所有数据库、所有采集源共用这一份，保证同一个分类在任何库里 id 相同。
 *
 * 规则：
 *  - 这里定义的 id 一旦上线就不要再改（改 id 等于历史数据分类错位）。
 *  - 新增分类只能往后追加新 id，不能复用。
 *  - 采集时把源站的 type_name 归一到这里的 name，写入 vod_items.category_id / category_name，
 *    原始 type_name 仍保留在 vod_item_sources 里便于溯源。
 */

export const CATEGORIES = [
  { id: 1, name: '动作片', slug: 'action' },
  { id: 2, name: '喜剧片', slug: 'comedy' },
  { id: 3, name: '爱情片', slug: 'romance' },
  { id: 4, name: '科幻片', slug: 'sci-fi' },
  { id: 5, name: '恐怖片', slug: 'horror' },
  { id: 6, name: '剧情片', slug: 'drama' },
  { id: 7, name: '战争片', slug: 'war' },
  { id: 8, name: '悬疑片', slug: 'suspense' },
  { id: 9, name: '犯罪片', slug: 'crime' },
  { id: 10, name: '冒险片', slug: 'adventure' },
  { id: 11, name: '奇幻片', slug: 'fantasy' },
  { id: 12, name: '动画片', slug: 'animation' },
  { id: 13, name: '纪录片', slug: 'documentary' },
  { id: 14, name: '武侠片', slug: 'martial' },
  { id: 15, name: '古装片', slug: 'costume' },
  { id: 16, name: '惊悚片', slug: 'thriller' },
  { id: 17, name: '灾难片', slug: 'disaster' },
  { id: 18, name: '音乐片', slug: 'music' },
  { id: 19, name: '运动片', slug: 'sport' },
  { id: 20, name: '家庭片', slug: 'family' },
  { id: 21, name: '历史片', slug: 'history' },
  { id: 22, name: '儿童片', slug: 'kids' },
  { id: 23, name: '同性片', slug: 'lgbt' },
  { id: 24, name: '国产剧', slug: 'cn-tv' },
  { id: 25, name: '港台剧', slug: 'hk-tw-tv' },
  { id: 26, name: '日韩剧', slug: 'jp-kr-tv' },
  { id: 27, name: '欧美剧', slug: 'us-eu-tv' },
  { id: 28, name: '海外剧', slug: 'overseas-tv' },
  { id: 29, name: '短剧', slug: 'short-drama' },
  { id: 30, name: '动漫', slug: 'anime' },
  { id: 31, name: '综艺', slug: 'variety' },
  { id: 32, name: '电影', slug: 'movie' },
  { id: 33, name: '电视剧', slug: 'tv-series' },
  { id: 34, name: '其他', slug: 'other' },
  { id: 35, name: '伦理片', slug: 'ethics' },
  { id: 36, name: '写真', slug: 'gravure' },
  { id: 99, name: '未分类', slug: 'unknown' },
];

/** 源站常见叫法 → 固定分类 id。改这里只会影响以后采集，不影响已入库数据。 */
const ALIASES = {
  // 电影类
  '动作': 1, '动作片': 1, '功夫片': 1, '武侠动作': 1,
  '喜剧': 2, '喜剧片': 2, '搞笑片': 2,
  '爱情': 3, '爱情片': 3, '言情片': 3,
  '科幻': 4, '科幻片': 4, '未来片': 4,
  '恐怖': 5, '恐怖片': 5, '惊悚恐怖': 5,
  '剧情': 6, '剧情片': 6,
  '战争': 7, '战争片': 7,
  '悬疑': 8, '悬疑片': 8, '推理片': 8,
  '犯罪': 9, '犯罪片': 9, '警匪片': 9,
  '冒险': 10, '冒险片': 10,
  '奇幻': 11, '奇幻片': 11, '魔幻片': 11,
  '动画': 12, '动画片': 12, '动画电影': 12,
  '纪录': 13, '纪录片': 13, '记录片': 13,
  '武侠': 14, '武侠片': 14,
  '古装': 15, '古装片': 15,
  '惊悚': 16, '惊悚片': 16,
  '灾难': 17, '灾难片': 17,
  '音乐': 18, '音乐片': 18, '歌舞片': 18,
  '运动': 19, '运动片': 19,
  '家庭': 20, '家庭片': 20,
  '历史': 21, '历史片': 21,
  '儿童': 22, '儿童片': 22,
  '同性': 23, '同性片': 23,
  // 剧集类
  '国产剧': 24, '国产电视剧': 24, '大陆剧': 24, '内地剧': 24,
  '港台剧': 25, '香港剧': 25, '台湾剧': 25,
  '日韩剧': 26, '日本剧': 26, '韩国剧': 26, '日剧': 26, '韩剧': 26,
  '欧美剧': 27, '美国剧': 27, '英剧': 27, '美剧': 27,
  '海外剧': 28, '其他剧': 28,
  '短剧': 29, '微短剧': 29, '竖屏剧': 29,
  '动漫': 30, '番剧': 30, '国漫': 30, '日漫': 30, '动画剧': 30,
  '综艺': 31, '综艺节目': 31, '真人秀': 31,
  '电影': 32, '影片': 32,
  '电视剧': 33, '连续剧': 33, '剧集': 33,
  // 港台 / 海外细分
  '港剧': 25, '港澳剧': 25, '台湾剧': 25, '台剧': 25,
  '泰剧': 28, '泰国剧': 28, '马泰剧': 28, '越南剧': 28, '印度剧': 28,
  'Netflix自制剧': 27, 'Netflix': 27,
  // 短剧细分（各站把短剧按题材拆得很碎）
  '女频恋爱': 29, '言情总裁': 29, '重生民国': 29, '年代穿越': 29, '穿越年代': 29,
  '现代都市': 29, '反转爽剧': 29, '爽剧': 29, '逆袭': 29, '赘婿': 29,
  '漫剧': 30, 'AI漫剧': 30, '动态漫': 30,
  // 体育 / 演出
  '体育': 19, '体育赛事': 19, 'NBA': 19, '足球': 19, '篮球': 19, '台球': 19,
  '斯诺克': 19, '其他赛事': 19,
  '演唱会': 18, '音乐现场': 18,
  '其他': 34, '其它': 34,
  // 伦理向（各站单独开了栏目，不并到「其他」）
  '伦理片': 35, '伦理': 35, '伦理电影': 35, '伦理剧': 35, '伦理向': 35,
  '韩国伦理': 35, '日本伦理': 35, '西方伦理': 35, '欧美伦理': 35, '香港伦理': 35, '台湾伦理': 35,
  '港台三级': 35, '三级片': 35, '成人片': 35, '成人': 35, '情色片': 35, '里番动漫': 35, '里番': 35,
  // 写真 / 热舞
  '写真': 36, '写真热舞': 36, '美女写真': 36, '热舞': 36, '福利写真': 36,
  '福利': 34, '两性课堂': 34,
  '预告片': 34, '预告': 34, '资讯': 34, '短片': 34, '西部片': 34, '科普学习': 34,
};

const BY_ID = new Map(CATEGORIES.map((c) => [c.id, c]));
const OTHER = BY_ID.get(34);
const UNKNOWN = BY_ID.get(99);

/** 只做最小归一：去空白、全角括号等噪音。 */
function clean(raw) {
  return String(raw || '')
    .replace(/\s+/g, '')
    .replace(/[（(].*?[)）]/g, '')
    .replace(/[·\-_/]/g, '')
    .trim();
}

/**
 * 单段分类名 → 固定分类（不做复合拆分，仅供 resolveCategory 内部使用）。
 * 识别不出来返回 null。
 */
function resolveOne(raw) {
  const s = clean(raw);
  if (!s) return null;

  if (ALIASES[s]) return { ...BY_ID.get(ALIASES[s]) };

  // 去掉尾缀再试一次：动作电影 → 动作，恐怖片 → 恐怖
  const stripped = s.replace(/(电影|片|剧|电视剧|连续剧)$/, '');
  if (stripped && ALIASES[stripped]) return { ...BY_ID.get(ALIASES[stripped]) };

  // 包含匹配（长词优先，避免"动作喜剧"被喜剧抢先）
  for (const k of SORTED_KEYS) {
    if (s.includes(k)) return { ...BY_ID.get(ALIASES[k]) };
  }

  return null;
}

const SORTED_KEYS = Object.keys(ALIASES).sort((a, b) => b.length - a.length);
// 只表示"大类"的分类：复合分类里遇到它们就让位给更具体的那个
const GENERIC_IDS = new Set([32, 33]);

/**
 * 把源站的分类名归一到固定分类。
 *
 * 支持复合写法（各站很常见）：`电视剧/国产剧`、`电影,动作片`、`动作|冒险`。
 * 先按分隔符拆段，优先取能识别的具体分类（跳过"电影/电视剧"这类大类），
 * 全是大类才用大类，都识别不了才落「其他(34)」。
 *
 * @returns {{id:number, name:string, slug:string}}
 */
export function resolveCategory(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { ...UNKNOWN };

  const parts = text.split(/[/\\,、|;；]+/).map((t) => t.trim()).filter(Boolean);
  const specific = [];
  const generic = [];
  for (const p of parts) {
    const hit = resolveOne(p);
    if (!hit) continue;
    (GENERIC_IDS.has(hit.id) ? generic : specific).push(hit);
  }

  if (specific.length) return specific[0];
  if (generic.length) return generic[0];

  // 整串再试一次（"动作喜剧"这类连写）
  const whole = resolveOne(text);
  if (whole) return whole;

  return { ...OTHER };
}

/** 建表时用来 seed 的唯一性校验表名。 */
export function categorySeedRows() {
  return CATEGORIES.map((c) => [c.id, c.name, c.slug, c.id]);
}
