import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import * as schema from "./schema";

const kindSchema = z.enum(["x_post", "aggregator", "report", "manual"]);
const statusSchema = z.enum(["todo", "important", "done"]);
const modeSchema = z.enum(["all", "account", "trending", "chinese", "accounts"]);
// 兴趣点离线搜集只用原来四种方式；「根据兴趣找账号」是即时搜索，不进兴趣点
const interestModeSchema = z.enum(["all", "account", "trending", "chinese"]);
// 每个兴趣点的离线提炼搜集参数：提炼条数上限（默认 50）、发帖时间范围
// （默认最近一天，可选最近一小时等多种，也可从起始时间到最近）、账号范围
// （界面上是「只从已关注账号获取」开关：关=全部信息，开=已关注账号列表
// 多选，可一键全部选择，也可只选部分）。
const interestTimeRangeSchema = z.enum([
  "last_1h",
  "last_6h",
  "last_1d",
  "last_3d",
  "last_7d",
  "last_30d",
  "since",
  "all",
]);
type InterestTimeRange = z.infer<typeof interestTimeRangeSchema>;
const interestAccountScopeSchema = z.enum(["all", "followed_all", "followed_some"]);
type InterestAccountScope = z.infer<typeof interestAccountScopeSchema>;
const TIME_RANGE_LABEL: Record<InterestTimeRange, string> = {
  last_1h: "最近一小时",
  last_6h: "最近六小时",
  last_1d: "最近一天",
  last_3d: "最近三天",
  last_7d: "最近一周",
  last_30d: "最近一个月",
  since: "从起始时间到现在",
  all: "不限发帖时间",
};
const TIME_RANGE_MS: Partial<Record<InterestTimeRange, number>> = {
  last_1h: 3600_000,
  last_6h: 6 * 3600_000,
  last_1d: 24 * 3600_000,
  last_3d: 3 * 24 * 3600_000,
  last_7d: 7 * 24 * 3600_000,
  last_30d: 30 * 24 * 3600_000,
};
// 入库来源标记：insertedAt=存进「已存信息」的时间；insertedBy=搜索者/存入者
// 是用户手动搜索后存入的（user）还是 Muse 存入的（muse，含用户离线时
// 按兴趣点搜集推荐的）；insertSource 细化渠道。旧数据回填见迁移 0006。
const insertedBySchema = z.enum(["user", "muse", "unknown"]);
const insertSourceSchema = z.enum([
  "user_search",
  "user_manual",
  "muse_offline",
  "muse_chat",
  "muse_refine",
  "muse_watch",
  "legacy",
]);
const INSERT_SOURCE_LABEL: Record<string, string> = {
  user_search: "我手动搜索存入",
  user_manual: "我手动加入",
  muse_offline: "Muse 离线搜集推荐存入",
  muse_chat: "Muse 聊天时存入",
  muse_refine: "Muse 提炼后存入",
  muse_watch: "Muse 关注账号新帖自动存入",
  legacy: "来源未记录",
};
// 确认字段三态：confirmed=已确认（用户自己存入的默认已确认，或认可AI推荐留下）；
// pending=待确认（AI精选少量先存进来，等用户上线或定点通知后确认）；
// to_delete=删除（不认可/不要了先标记隐藏，定期清理任务真删，清理前可恢复）。
const confirmStatusSchema = z.enum(["confirmed", "pending", "to_delete"]);
type ConfirmStatus = z.infer<typeof confirmStatusSchema>;
// 存入时可带的图片/视频链接与分数分项（只存链接不存文件；没有就留空/0）
const mediaRequestFields = {
  imageUrl: z.string().max(2000).default(""),
  videoUrl: z.string().max(2000).default(""),
  videoPosterUrl: z.string().max(2000).default(""),
  fitScore: z.number().int().min(0).max(40).default(0),
  freshnessScore: z.number().int().min(0).max(20).default(0),
  heatScore: z.number().int().min(0).max(40).default(0),
};
function mediaInsertValues(args: {
  imageUrl?: string;
  videoUrl?: string;
  videoPosterUrl?: string;
  fitScore?: number;
  freshnessScore?: number;
  heatScore?: number;
}) {
  return {
    imageUrl: cleanMediaUrl(args.imageUrl ?? ""),
    videoUrl: cleanMediaUrl(args.videoUrl ?? ""),
    videoPosterUrl: cleanMediaUrl(args.videoPosterUrl ?? ""),
    fitScore: Math.max(0, Math.min(40, args.fitScore ?? 0)),
    freshnessScore: Math.max(0, Math.min(20, args.freshnessScore ?? 0)),
    heatScore: Math.max(0, Math.min(40, args.heatScore ?? 0)),
  };
}

const CONFIRM_STATUS_LABEL: Record<ConfirmStatus, string> = {
  confirmed: "已确认",
  pending: "待确认",
  to_delete: "待删除",
};
// Muse 在聊天里直接存入的待确认上限：最近 20 条不重复的，用户确认一批才再进
// 下一批。兴趣点离线搜集不走这个数，改走每个兴趣点自己设定的提炼条数上限
// （refineLimit，默认 50）：设定多少每轮最多留多少；待确认满额不停更，
// 新条目分数更高就换掉待确认里最低分的那条，同样不让待确认越攒越多。
const MAX_PENDING_AI = 20;
function confirmStatusOf(source: z.infer<typeof insertSourceSchema>): ConfirmStatus {
  if (source === "muse_watch") return "confirmed";
  return insertedByOf(source) === "muse" ? "pending" : "confirmed";
}
async function pendingAiCount(ctx: Ctx): Promise<number> {
  const db = ctx.db<typeof schema>();
  const [saved, hits] = await Promise.all([
    db.select({ id: schema.savedItems.id }).from(schema.savedItems)
      .where(and(eq(schema.savedItems.insertedBy, "muse"), eq(schema.savedItems.confirmStatus, "pending"))),
    db.select({ id: schema.interestHits.id }).from(schema.interestHits)
      .where(and(eq(schema.interestHits.status, "new"), eq(schema.interestHits.confirmStatus, "pending"))),
  ]);
  return saved.length + hits.length;
}
function insertedByOf(source: z.infer<typeof insertSourceSchema>): z.infer<typeof insertedBySchema> {
  if (source.startsWith("user_")) return "user";
  if (source.startsWith("muse_")) return "muse";
  return "unknown";
}

const savedItemSchema = z.object({
  id: z.number(),
  title: z.string(),
  url: z.string(),
  source: z.string(),
  snippet: z.string(),
  kind: kindSchema,
  handle: z.string().nullable(),
  tags: z.string(),
  status: statusSchema,
  note: z.string(),
  originQuery: z.string(),
  publishedLabel: z.string(),
  imageUrl: z.string(),
  videoUrl: z.string(),
  videoPosterUrl: z.string(),
  fitScore: z.number(),
  freshnessScore: z.number(),
  heatScore: z.number(),
  insertedAt: z.string(),
  insertedBy: insertedBySchema,
  insertSource: insertSourceSchema,
  userConfirmed: z.boolean(),
  confirmStatus: confirmStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

const searchResultSchema = z.object({
  title: z.string(),
  url: z.string(),
  source: z.string(),
  snippet: z.string(),
  kind: kindSchema,
  handle: z.string().nullable(),
  handles: z.array(z.string()),
  publishedLabel: z.string(),
  rank: z.number(),
  // 图片/视频只带链接：imageUrl 帖子图/封面图，videoUrl 可直接播放的
  // 视频链接（拿不到为空），videoPosterUrl 视频封面。没有就空字符串。
  imageUrl: z.string(),
  videoUrl: z.string(),
  videoPosterUrl: z.string(),
  // 感受到的热度（0-40）：这条在公开搜索里反复出现、被多处转载的间接
  // 热度，不是 X 官方浏览/转发数；感受不到热度为 0，不硬加。
  heatScore: z.number(),
  repeatCount: z.number(),
});

type SearchResult = z.infer<typeof searchResultSchema>;

/* 「根据兴趣找账号」：从公开搜索结果里整理出的账号，带一条出处线索 */
const discoveredAccountSchema = z.object({
  handle: z.string(),
  profileUrl: z.string(),
  evidenceCount: z.number(),
  sampleTitle: z.string(),
  sampleUrl: z.string(),
  sampleSnippet: z.string(),
  sampleKind: kindSchema,
  publishedLabel: z.string(),
});

type DiscoveredAccount = z.infer<typeof discoveredAccountSchema>;

const interestSchema = z.object({
  id: z.number(),
  title: z.string(),
  keywords: z.string(),
  note: z.string(),
  mode: interestModeSchema,
  refineLimit: z.number(),
  collectIntervalHours: z.number(),
  timeRange: interestTimeRangeSchema,
  timeStart: z.string().nullable(),
  accountScope: interestAccountScopeSchema,
  accountHandles: z.array(z.string()),
  scopeInterestTitles: z.array(z.string()),
  enabled: z.boolean(),
  collectSelected: z.boolean(),
  lastSearchedAt: z.string().nullable(),
  lastFoundCount: z.number(),
  totalFoundCount: z.number(),
  newCount: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const hitSchema = z.object({
  id: z.number(),
  interestId: z.number(),
  interestTitle: z.string(),
  title: z.string(),
  url: z.string(),
  source: z.string(),
  snippet: z.string(),
  kind: kindSchema,
  handle: z.string().nullable(),
  publishedLabel: z.string(),
  refineReason: z.string(),
  relevance: z.number(),
  fitScore: z.number(),
  freshnessScore: z.number(),
  heatScore: z.number(),
  imageUrl: z.string(),
  videoUrl: z.string(),
  videoPosterUrl: z.string(),
  status: z.enum(["new", "saved", "dismissed"]),
  confirmStatus: confirmStatusSchema,
  insertedAt: z.string(),
  insertedBy: insertedBySchema,
  insertSource: insertSourceSchema,
  createdAt: z.string(),
});

const AGGREGATOR_HOSTS = [
  "techtwitter.com",
  "xzhishu.com",
  "dailygram.me",
  "tweetstream.io",
  "trendrundown.com",
  "sotwe.com",
  "nitter.net",
  "twstalker.com",
  "xnews.0xenzyme.dev",
  "autobound.ai",
  "bizn.org",
];

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

function classify(url: string): z.infer<typeof kindSchema> {
  const host = hostOf(url);
  if (host === "x.com" || host === "twitter.com" || host.endsWith(".twitter.com") || host.endsWith(".x.com")) {
    return "x_post";
  }
  if (AGGREGATOR_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return "aggregator";
  return "report";
}

function extractHandles(text: string): string[] {
  // 后面紧跟省略号的是被截断的半截账号（如 @ask…），不能当真账号收进来
  const found = (text.match(/@([A-Za-z0-9_]{2,15})\b(?![.…])/g) ?? []).map((raw) => raw.slice(1));
  // 摘要里贴的 x.com/<账号>/status/… 链接也算这个账号的一条线索
  for (const match of text.matchAll(
    /(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{2,15})(?:\/|\b)/gi,
  )) {
    const handle = match[1];
    if (handle && !["home", "explore", "search", "i", "settings"].includes(handle.toLowerCase())) {
      found.push(handle);
    }
  }
  // Return with original casing of first occurrence
  const out: string[] = [];
  const used = new Set<string>();
  for (const handle of found) {
    const key = handle.toLowerCase();
    if (!used.has(key)) {
      used.add(key);
      out.push(handle);
    }
  }
  // 账号清单类文章一条摘要里能提到上百个账号，上限放宽免得把后面的都丢了
  return out.slice(0, 80);
}

function handleFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, "").toLowerCase();
    if (host === "x.com" || host === "twitter.com") {
      const first = u.pathname.split("/").filter(Boolean)[0];
      if (first && !["home", "explore", "search", "i", "settings", "notifications", "messages"].includes(first.toLowerCase())) {
        return first;
      }
    }
    if (host === "dailygram.me") {
      const parts = u.pathname.split("/").filter(Boolean);
      if (parts[0] === "x" && parts[1]) return parts[1];
    }
    if (host === "tweetstream.io") {
      const parts = u.pathname.split("/").filter(Boolean);
      if (parts[0] === "accounts" && parts[1]) return parts[1];
    }
    // 这几个聚合站的账号页就是 /<账号>，第一段即账号名
    if (host === "sotwe.com" || host === "nitter.net" || host === "twstalker.com") {
      const first = u.pathname.split("/").filter(Boolean)[0];
      if (
        first &&
        /^[A-Za-z0-9_]{2,15}$/.test(first) &&
        !["search", "explore", "trending", "login", "about"].includes(first.toLowerCase())
      ) {
        return first;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/* ---------- 兴趣点离线搜集参数：校验与解析 ---------- */

function parseAccountHandles(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((h): h is string => typeof h === "string");
  } catch {
    return [];
  }
}

function normalizeHandles(handles: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of handles) {
    const handle = raw.trim().replace(/^@/, "");
    if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) continue;
    const key = handle.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(handle);
  }
  return out;
}

type InterestCollectParams = {
  refineLimit: number;
  collectIntervalHours: number;
  timeRange: InterestTimeRange;
  timeStart: string | null;
  accountScope: InterestAccountScope;
  accountHandles: string[];
  scopeInterestTitles: string[];
};

function normalizeTerms(terms: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of terms) {
    const term = raw.trim().slice(0, 100);
    if (!term || seen.has(term.toLowerCase())) continue;
    seen.add(term.toLowerCase());
    out.push(term);
  }
  return out.slice(0, 50);
}

/* 参数组合校验：起始时间方式必须有起始时间且不能在将来；
   「只从已关注账号获取」开关打开（followed_some）必须至少选一个账号。 */
function validateCollectParams(params: InterestCollectParams): InterestCollectParams {
  const accountHandles = normalizeHandles(params.accountHandles);
  let timeStart: string | null = null;
  if (params.timeRange === "since") {
    const startMs = params.timeStart ? Date.parse(params.timeStart) : NaN;
    if (Number.isNaN(startMs)) {
      throw new Error("发帖时间选了「从起始时间到现在」，请先设定起始时间。");
    }
    if (startMs > Date.now() + 5 * 60_000) {
      throw new Error("起始时间不能设在将来，请改一个已经过去的时间。");
    }
    timeStart = new Date(startMs).toISOString();
  }
  if (params.accountScope === "followed_some" && accountHandles.length === 0) {
    throw new Error("「只从已关注账号获取」开关已打开，请点同一行最右边的「选择账号」按钮，进去至少勾选一个已关注账号，或点「一键全选」。");
  }
  return {
    ...params,
    timeStart,
    accountHandles,
    scopeInterestTitles: normalizeTerms(params.scopeInterestTitles),
  };
}

/* 发帖时间判断：X 原帖链接里的帖子 ID 本身带时间戳（snowflake），最准；
   其余结果按公开搜索给出的时间标记粗略换算（相对时间/日期）。
   看不出时间的返回 null——限定了时间范围时这类不收，选不限时间才收。 */
function publishedAtMs(result: SearchResult): number | null {
  const status = result.url.match(/\/status\/(\d{15,})/);
  if (status?.[1]) {
    try {
      const ms = Number(BigInt(status[1]) >> 22n) + 1288834974657;
      if (ms > 1_200_000_000_000 && ms < Date.now() + 24 * 3600_000) return ms;
    } catch {
      // ID 异常就退回时间标记
    }
  }
  const t = result.publishedLabel.trim().toLowerCase();
  if (!t) return null;
  const now = Date.now();
  if (/刚刚|just now/.test(t)) return now;
  const rel = t.match(
    /(\d+)\s*(分钟|小时|天|周|个月|月|年|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|m|h|d)\s*(前|ago)/,
  );
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2] ?? "";
    const unitMs = /分钟|minute|min|^m$/.test(unit)
      ? 60_000
      : /小时|hour|hr|^h$/.test(unit)
        ? 3600_000
        : /^天|day|^d$/.test(unit)
          ? 24 * 3600_000
          : /周|week/.test(unit)
            ? 7 * 24 * 3600_000
            : /月|month/.test(unit)
              ? 30 * 24 * 3600_000
              : 365 * 24 * 3600_000;
    return now - n * unitMs;
  }
  if (/今天|today/.test(t)) return now - 12 * 3600_000;
  if (/昨天|yesterday/.test(t)) return now - 36 * 3600_000;
  if (/前天/.test(t)) return now - 60 * 3600_000;
  if (/上周|last week/.test(t)) return now - 7 * 24 * 3600_000;
  if (/上个月|last month/.test(t)) return now - 30 * 24 * 3600_000;
  if (/去年|last year/.test(t)) return now - 365 * 24 * 3600_000;
  const dateOnly = t.match(/^(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})日?$/);
  if (dateOnly) {
    // 只有日期没有时刻：按当天中午（UTC）算，粗略判断够用
    const d = Date.UTC(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 12);
    return Number.isNaN(d) ? null : d;
  }
  if (/20\d{2}/.test(t)) {
    const parsed = Date.parse(result.publishedLabel.trim());
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

function timeCutoffMs(params: { timeRange: InterestTimeRange; timeStart: string | null }): number | null {
  if (params.timeRange === "all") return null;
  if (params.timeRange === "since") {
    const startMs = params.timeStart ? Date.parse(params.timeStart) : NaN;
    return Number.isNaN(startMs) ? null : startMs;
  }
  const span = TIME_RANGE_MS[params.timeRange];
  return span ? Date.now() - span : null;
}

function cleanSnippet(raw: string | null): string {
  if (!raw) return "";
  const lines = raw
    .split("\n")
    .map((l) => l.trim())
    .filter(
      (l) =>
        l.length > 0 &&
        !/^last updated:/i.test(l) &&
        !/^last crawl:/i.test(l) &&
        l !== "..." &&
        l !== "…",
    );
  let text = lines.join(" ").replace(/\s+/g, " ").trim();
  // Strip markdown artifacts from upstream excerpts
  text = text
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/#{1,6}\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length > 520) text = `${text.slice(0, 520)}…`;
  return text;
}

function hasCjk(s: string): boolean {
  return /[\u4e00-\u9fff]/.test(s);
}

type TopicExpansion = {
  english: string;
  abbreviations: string[];
  subtopicsZh: string[];
  subtopicsEn: string[];
  entities: string[];
  hashtags: string[];
};

/*
 * 搜索前先把话题展开：英文名/缩写 + 中英文子方向（搜账号和找内容都用）。
 * 实测公开搜索每组只回 2–7 条：只拼 3 组查询时「人工智能」找内容只有
 * 15 条，不是 X 上只有这么多，是查询太少。只搜中文词还会漏掉英文区
 * （X 上聊人工智能的主要是英文账号）；拆子方向、多角度分别搜再合并
 * 去重，覆盖面大得多。展开失败就退回只用原词多角度搜，不挡搜索。
 */
async function expandTopic(ctx: Ctx, topic: string): Promise<TopicExpansion> {
  const fallback: TopicExpansion = {
    english: hasCjk(topic) ? "" : topic,
    abbreviations: [],
    subtopicsZh: [],
    subtopicsEn: [],
    entities: [],
    hashtags: [],
  };
  try {
    const out = await ctx.inference.complete(
      `用户想在 X（推特）上找「${topic}」相关的内容和常聊这个话题的账号。请给出这个话题的英文名称（最常用的说法）、常用英文缩写（没有就给空数组），以及 20 个中文子方向和 20 个英文子方向（子方向是这个话题下常被单独讨论的分支，如人工智能的子方向有大模型、AI智能体、机器学习等；英文子方向用英文写）、16 个与这个话题关系最密切的公司/产品/人物名称（用它们在 X 上最常用的写法，中英文都可以，如人工智能的 OpenAI、ChatGPT、Claude 等），以及 12 个 X 上聊这个话题常用的话题标签（不带 # 号，英文为主）。子方向要具体、互不重复，不要带 X、推特、账号这类词。`,
      {
        schema: z.object({
          english: z.string(),
          abbreviations: z.array(z.string()),
          subtopicsZh: z.array(z.string()),
          subtopicsEn: z.array(z.string()),
          entities: z.array(z.string()),
          hashtags: z.array(z.string()),
        }),
        timeout_secs: 25,
      },
    );
    const clean = (arr: string[], max = 20) =>
      arr.map((s) => s.trim()).filter((s) => s.length > 0 && s.length <= 40).slice(0, max);
    return {
      english: out.english.trim().slice(0, 60) || fallback.english,
      abbreviations: clean(out.abbreviations).slice(0, 3),
      subtopicsZh: clean(out.subtopicsZh),
      subtopicsEn: clean(out.subtopicsEn),
      entities: clean(out.entities, 16),
      hashtags: clean(out.hashtags, 12)
        .map((h) => h.replace(/^#/, "").replace(/\s+/g, ""))
        .filter((h) => /^[A-Za-z0-9_\u4e00-\u9fff]+$/.test(h))
        .slice(0, 12),
    };
  } catch {
    return fallback;
  }
}

function buildQueries(
  query: string,
  mode: z.infer<typeof modeSchema>,
  expansion?: TopicExpansion,
): { q: string; lang: string }[] {
  const q = query.trim();
  const handle = q.replace(/^@/, "");
  const isHandle = /^@[A-Za-z0-9_]{1,15}$/.test(q);
  const topic = q.replace(/^@/, "");
  const en = expansion?.english || (hasCjk(topic) ? "" : topic);
  const abbrs = expansion?.abbreviations ?? [];
  const subsZh = expansion?.subtopicsZh ?? [];
  const subsEn = expansion?.subtopicsEn ?? [];
  const entities = expansion?.entities ?? [];
  const hashtags = expansion?.hashtags ?? [];
  let list: { q: string; lang: string }[] = [];
  /*
   * 条数为什么少：公开搜索每组查询只回 2–7 条，角度相近的查询结果还
   * 大量重叠。实测「人工智能」：21 组查询合并去重 78 条（用户实际搜到
   * 76 条，确实偏少——X 上聊人工智能的帖子远不止这些，是查询角度不够，
   * 不是 X 上只有这么多）；扩到 61 组拉开角度的查询（最新/热议/线程/
   * 爆款/聚合站/子方向各搜各的）合并去重 227 条，用户实搜 245 条；
   * 用户问还能再扩吗——能：子方向 12→16（中英各）、再加相关公司/
   * 产品/人物和常用话题标签各搜一遍，全部线索约 120 组，上限
   * 300→600。再往上每加一组新结果越来越少（角度越搜越重叠），
   * 且耗时和无关结果都会涨，所以这一档先到这里。边界不变：这是公开搜索索引到的
   * 公开帖子/聚合/报道，不是 X 官方搜索的全部结果，冷门话题仍会少。
   */
  if (mode === "accounts") {
    list = [
      { q: `${topic} 推特账号推荐 值得关注`, lang: "zh" },
      { q: `中文推特 ${topic} 博主 账号`, lang: "zh" },
      { q: `${topic} 推特博主清单`, lang: "zh" },
      { q: `中文X ${topic} 头部博主`, lang: "zh" },
      { q: `${topic} X 热门帖子 热推`, lang: "zh" },
      { q: `${topic} 推特 经常讨论 账号`, lang: "zh" },
      { q: `${topic} 推特 大V 观点`, lang: "zh" },
      { q: `${topic} 中文圈 推特 博主 推荐`, lang: "zh" },
      { q: `${topic} X 账号 帖子 推荐`, lang: "zh" },
      { q: `${topic} techtwitter 热门推文`, lang: "zh" },
    ];
    if (en) {
      list.push(
        { q: `${en} X Twitter accounts to follow`, lang: "en" },
        { q: `best ${en} accounts on X Twitter`, lang: "en" },
        { q: `who to follow on X ${en} researchers influencers`, lang: "en" },
        { q: `top ${en} influencers on X Twitter list`, lang: "en" },
        { q: `${en} experts to follow on Twitter`, lang: "en" },
        { q: `${en} trending tweets X`, lang: "en" },
        { q: `${en} influencers X posts discussion`, lang: "en" },
        { q: `${en} thought leaders on X Twitter`, lang: "en" },
        { q: `${en} viral tweets X`, lang: "en" },
        { q: `${en} thread X Twitter`, lang: "en" },
      );
    }
    for (const abbr of abbrs) {
      list.push(
        { q: `${abbr} accounts to follow X Twitter`, lang: "en" },
        { q: `${abbr} influencers X Twitter`, lang: "en" },
      );
    }
    for (const sub of subsZh.slice(0, 16)) {
      list.push({ q: `${sub} 推特账号 值得关注`, lang: "zh" });
    }
    for (const sub of subsEn.slice(0, 16)) {
      list.push({ q: `${sub} accounts to follow X Twitter`, lang: "en" });
    }
    for (const entity of entities.slice(0, 8)) {
      list.push({ q: `${entity} X Twitter account posts`, lang: "en" });
    }
    for (const tag of hashtags.slice(0, 6)) {
      list.push({ q: `#${tag} X Twitter posts`, lang: "en" });
    }
  } else if (mode === "account" || (mode === "all" && isHandle)) {
    list = [
      { q: `@${handle} X Twitter latest post`, lang: "en" },
      { q: `${handle} 在 X 上发布`, lang: "zh" },
      { q: `@${handle} X account posts`, lang: "en" },
      { q: `@${handle} tweets thread`, lang: "en" },
      { q: `${handle} said on X Twitter`, lang: "en" },
      { q: `${handle} posted on X announcement`, lang: "en" },
      { q: `@${handle} 推特 最新动态`, lang: "zh" },
      { q: `@${handle} sotwe`, lang: "en" },
      { q: `@${handle} tweetstream`, lang: "en" },
      { q: `@${handle} X post today`, lang: "en" },
      { q: `${handle} X Twitter news post`, lang: "en" },
      { q: `@${handle} viral tweet X`, lang: "en" },
      { q: `@${handle} twstalker`, lang: "en" },
      { q: `@${handle} 推特 发帖 最新`, lang: "zh" },
      { q: `${handle} 在推特上说`, lang: "zh" },
      { q: `@${handle} X thread discussion`, lang: "en" },
      { q: `@${handle} nitter`, lang: "en" },
      { q: `@${handle} dailygram X`, lang: "en" },
      { q: `${handle} 推特 帖子 转发 热议`, lang: "zh" },
      { q: `@${handle} X announcement this week`, lang: "en" },
      { q: `${handle} 在 X 上回应`, lang: "zh" },
      { q: `@${handle} tweet thread discussion replies`, lang: "en" },
      { q: `site:x.com/${handle}/status`, lang: "en" },
      { q: `x.com/${handle}/status 最新帖子`, lang: "zh" },
      { q: `"x.com/${handle}/status"`, lang: "en" },
      { q: `site:twitter.com/${handle}/status`, lang: "en" },
    ];
  } else if (mode === "trending") {
    list = [
      { q: `${q} trending tweets X today`, lang: "en" },
      { q: `${q} X 热门帖子`, lang: "zh" },
      { q: `trending on X ${q}`, lang: "en" },
      { q: `${q} 推特 热推 今天`, lang: "zh" },
      { q: `${q} X 中文热点`, lang: "zh" },
      { q: `${q} 推特 爆款帖子 转发`, lang: "zh" },
      { q: `中文推特 ${q} 热议`, lang: "zh" },
      { q: `${q} techtwitter 热门推文`, lang: "zh" },
    ];
    if (en && en !== q) {
      list.push(
        { q: `${en} trending on X Twitter`, lang: "en" },
        { q: `${en} viral tweets X`, lang: "en" },
        { q: `${en} trending tweets this week`, lang: "en" },
        { q: `#${en.replace(/\s+/g, "")} trending X Twitter`, lang: "en" },
      );
    }
    for (const abbr of abbrs.slice(0, 2)) {
      list.push(
        { q: `${abbr} trending tweets X today`, lang: "en" },
        { q: `${abbr} viral tweets this week`, lang: "en" },
      );
    }
    for (const sub of subsZh.slice(0, 12)) {
      list.push({ q: `${sub} 推特 热推`, lang: "zh" });
    }
    for (const sub of subsEn.slice(0, 12)) {
      list.push({ q: `${sub} trending tweets X`, lang: "en" });
    }
    for (const entity of entities.slice(0, 8)) {
      list.push({ q: `${entity} trending tweets X`, lang: "en" });
    }
    for (const tag of hashtags.slice(0, 6)) {
      list.push({ q: `#${tag} trending X Twitter`, lang: "en" });
    }
  } else if (mode === "chinese") {
    list = [
      { q: `${q} X 中文热点`, lang: "zh" },
      { q: `${q} 推特 热门帖子`, lang: "zh" },
      { q: `${q} 在 X 上`, lang: "zh" },
      { q: `中文推特 ${q} 热议`, lang: "zh" },
      { q: `${q} X指数榜 热推`, lang: "zh" },
      { q: `${q} 中文圈 推特 讨论`, lang: "zh" },
      { q: `${q} techtwitter 热门推文`, lang: "zh" },
      { q: `${q} 推特 最新消息 今天`, lang: "zh" },
      { q: `${q} X 最新动态 本周`, lang: "zh" },
      { q: `${q} 推特 线程 长文`, lang: "zh" },
      { q: `${q} 推特 大V 观点`, lang: "zh" },
      { q: `${q} xzhishu 热推`, lang: "zh" },
    ];
    for (const sub of subsZh.slice(0, 16)) {
      list.push({ q: `${sub} 中文推特 热门`, lang: "zh" });
    }
    for (const sub of subsZh.slice(0, 10)) {
      list.push({ q: `${sub} 推特 最新 讨论`, lang: "zh" });
    }
    for (const entity of entities.slice(0, 8)) {
      list.push({ q: `${entity} 推特 热门 讨论`, lang: "zh" });
    }
  } else {
    // 全部线索（找内容）：主话题中英文多角度 + 全部子方向各搜一遍，
    // 热门话题一次两百条上下（实测见上方注释），界面分批显示。
    list = [
      { q: `${q} X Twitter`, lang: hasCjk(q) ? "zh" : "en" },
      { q: `${q} 在 X 上发布`, lang: "zh" },
      { q: `${q} X 热门帖子`, lang: "zh" },
      { q: `${q} 推特 热推`, lang: "zh" },
      { q: `${q} X 中文热点`, lang: "zh" },
      { q: `${q} 推特 讨论 观点`, lang: "zh" },
      { q: `${q} xzhishu 热推`, lang: "zh" },
      { q: `${q} 推特 最新消息 今天`, lang: "zh" },
      { q: `${q} X 最新动态 本周`, lang: "zh" },
      { q: `${q} 推特 线程 长文`, lang: "zh" },
      { q: `${q} X 爆款帖子 转发`, lang: "zh" },
      { q: `中文推特 ${q} 热议 争议`, lang: "zh" },
      { q: `${q} techtwitter 热门推文`, lang: "zh" },
      { q: `${q} 推特 大V 观点`, lang: "zh" },
      { q: `${q} 推特 教程 分享 经验`, lang: "zh" },
      { q: `${q} X 开源项目 工具推荐`, lang: "zh" },
      { q: `${q} 推特 预测 趋势 未来`, lang: "zh" },
      { q: `${q} X 发布 新品 上线`, lang: "zh" },
      { q: `${q} 推特 案例 实测 评测`, lang: "zh" },
      { q: `${q} X 本周大事 汇总`, lang: "zh" },
    ];
    const enName = en || q;
    list.push(
      { q: `${enName} X Twitter post`, lang: "en" },
      { q: `${enName} trending tweets X`, lang: "en" },
      { q: `${enName} discussion on X Twitter`, lang: "en" },
      { q: `${enName} posted on X`, lang: "en" },
      { q: `${enName} latest news X Twitter today`, lang: "en" },
      { q: `${enName} viral tweets this week`, lang: "en" },
      { q: `${enName} thread X Twitter`, lang: "en" },
      { q: `${enName} announcement posted on X`, lang: "en" },
      { q: `${enName} debate on X Twitter`, lang: "en" },
      { q: `${enName} research X Twitter thread`, lang: "en" },
      { q: `${enName} sotwe tweets`, lang: "en" },
      { q: `${enName} twstalker`, lang: "en" },
      { q: `#${enName.replace(/\s+/g, "")} X tweets`, lang: "en" },
      { q: `${enName} tutorial tips X Twitter thread`, lang: "en" },
      { q: `${enName} open source X Twitter`, lang: "en" },
      { q: `${enName} predictions future X Twitter`, lang: "en" },
      { q: `${enName} launch release posted on X`, lang: "en" },
      { q: `${enName} benchmarks results X Twitter`, lang: "en" },
      { q: `${enName} this week roundup X Twitter`, lang: "en" },
    );
    // 主话题再加一批角度：融资/监管/论文/争议/应用落地等，中英文各搜
    list.push(
      { q: `${q} 推特 融资 投资 公司动态`, lang: "zh" },
      { q: `${q} X 监管 政策 法规`, lang: "zh" },
      { q: `${q} 推特 论文 研究突破`, lang: "zh" },
      { q: `${q} X 争议 质疑 风险`, lang: "zh" },
      { q: `${q} 推特 应用落地 商业化`, lang: "zh" },
      { q: `${q} X 创业公司 产品发布`, lang: "zh" },
      { q: `${q} 推特 行业报告 数据`, lang: "zh" },
      { q: `${q} X 人才 招聘 团队`, lang: "zh" },
      { q: `${enName} funding investment X Twitter`, lang: "en" },
      { q: `${enName} regulation policy X Twitter`, lang: "en" },
      { q: `${enName} paper research breakthrough X Twitter`, lang: "en" },
      { q: `${enName} controversy debate risks X Twitter`, lang: "en" },
      { q: `${enName} startup product launch X Twitter`, lang: "en" },
      { q: `${enName} industry report data X Twitter`, lang: "en" },
      { q: `${enName} use cases applications X Twitter`, lang: "en" },
      { q: `${enName} tools resources X Twitter thread`, lang: "en" },
    );
    for (const abbr of abbrs.slice(0, 3)) {
      list.push(
        { q: `${abbr} trending tweets X`, lang: "en" },
        { q: `${abbr} X Twitter discussion`, lang: "en" },
        { q: `${abbr} news on X Twitter today`, lang: "en" },
        { q: `#${abbr} trending X Twitter`, lang: "en" },
      );
    }
    for (const sub of subsZh.slice(0, 20)) {
      list.push({ q: `${sub} X 推特 热门`, lang: "zh" });
    }
    for (const sub of subsZh.slice(0, 14)) {
      list.push({ q: `${sub} 推特 最新 讨论`, lang: "zh" });
    }
    for (const sub of subsZh.slice(0, 10)) {
      list.push({ q: `${sub} 推特 工具 教程 分享`, lang: "zh" });
    }
    for (const sub of subsEn.slice(0, 20)) {
      list.push({ q: `${sub} trending tweets X`, lang: "en" });
    }
    for (const sub of subsEn.slice(0, 14)) {
      list.push({ q: `${sub} X Twitter discussion`, lang: "en" });
    }
    for (const sub of subsEn.slice(0, 10)) {
      list.push({ q: `${sub} news X Twitter today`, lang: "en" });
    }
    // 相关公司/产品/人物和常用话题标签各搜一遍：帖子里常只提它们、不提话题词
    for (const entity of entities.slice(0, 16)) {
      list.push({ q: `${entity} X Twitter post discussion`, lang: "en" });
    }
    for (const entity of entities.slice(0, 10)) {
      list.push({ q: `${entity} 推特 最新 讨论`, lang: "zh" });
    }
    for (const entity of entities.slice(0, 8)) {
      list.push({ q: `${entity} announcement on X Twitter`, lang: "en" });
    }
    for (const tag of hashtags.slice(0, 12)) {
      list.push({ q: `#${tag} X Twitter tweets`, lang: "en" });
    }
  }
  const seen = new Set<string>();
  return list.filter((item) => {
    if (seen.has(item.q)) return false;
    seen.add(item.q);
    return true;
  });
}

// 去重键：同一页带不同跟踪参数（utm 等）只算一条，免得占掉名额
function urlKey(url: string): string {
  try {
    const u = new URL(url);
    const drop: string[] = [];
    u.searchParams.forEach((_value, key) => {
      if (/^(utm_|ref$|ref_src$|s$|t$)/i.test(key)) drop.push(key);
    });
    for (const key of drop) u.searchParams.delete(key);
    u.hash = "";
    return u.toString().replace(/\/$/, "").toLowerCase();
  } catch {
    return url.replace(/\/$/, "").toLowerCase();
  }
}

/* ---------- 图片/视频链接（只存链接，不存文件）与感受到的热度 ----------
   公开搜索本身不给图片字段。媒体链接从三处拿，拿到哪算哪、拿不到留空，
   界面就不显示图，绝不编造：
   1) 结果链接本身就是图片/视频直链；
   2) 标题/摘要里出现的 pbs.twimg.com 帖子图、video.twimg.com 视频直链；
   3) 打开结果页面读它的 og:image / og:video 等公开标签（报道、聚合页
      一般都有封面图，有些聚合页正文里还有帖子原图和视频直链）。
   不登录 X：x.com 原帖页读不到这些标签时就留空，靠引用它的聚合/报道页带图。
   只抓公开 http/https 页面，内网地址不抓，超时和大小都有上限。 */
type MediaLinks = { imageUrl: string; videoUrl: string; videoPosterUrl: string };
const EMPTY_MEDIA: MediaLinks = { imageUrl: "", videoUrl: "", videoPosterUrl: "" };

function isPublicHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return false;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const [a = 0, b = 0] = host.split(".").map(Number);
      if (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return false;
    }
    if (host.includes(":")) return false; // IPv6 字面地址不抓
    return true;
  } catch {
    return false;
  }
}

function cleanMediaUrl(raw: string | null | undefined, base?: string): string {
  if (!raw) return "";
  let value = raw.trim().replace(/&amp;/g, "&").replace(/\\u0026/g, "&").replace(/\\\//g, "/");
  value = value.replace(/[)"'<>]+$/, "");
  try {
    const u = base ? new URL(value, base) : new URL(value);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    const out = u.toString();
    return out.length <= 2000 && isPublicHttpUrl(out) ? out : "";
  } catch {
    return "";
  }
}

const IMAGE_EXT = /\.(?:jpe?g|png|webp|gif)(?:[?#]|$)/i;
const VIDEO_EXT = /\.(?:mp4|webm|mov|m3u8)(?:[?#]|$)/i;

function mediaFromText(text: string): MediaLinks {
  const media: MediaLinks = { ...EMPTY_MEDIA };
  const urls = text.match(/https?:\/\/[^\s"'<>\\]+/g) ?? [];
  for (const raw of urls) {
    const url = cleanMediaUrl(raw);
    if (!url) continue;
    const host = hostOf(url);
    if (!media.videoUrl && (host === "video.twimg.com" || VIDEO_EXT.test(url))) {
      media.videoUrl = url;
      continue;
    }
    if (host === "pbs.twimg.com") {
      if (/\/profile_images\//.test(url)) continue; // 头像不是帖子图
      if (/\/(?:amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\//.test(url)) {
        if (!media.videoPosterUrl) media.videoPosterUrl = url;
      } else if (!media.imageUrl) {
        media.imageUrl = url;
      }
      continue;
    }
    if (!media.imageUrl && IMAGE_EXT.test(url) && !/favicon|logo|avatar|profile/i.test(url)) {
      media.imageUrl = url;
    }
  }
  return media;
}

function mergeMedia(primary: MediaLinks, fallback: MediaLinks): MediaLinks {
  return {
    imageUrl: primary.imageUrl || fallback.imageUrl,
    videoUrl: primary.videoUrl || fallback.videoUrl,
    videoPosterUrl: primary.videoPosterUrl || fallback.videoPosterUrl,
  };
}

function metaContent(html: string, names: string[]): string {
  for (const name of names) {
    const re1 = new RegExp(
      `<meta[^>]+(?:property|name)=["']${name.replace(/:/g, "\\:")}["'][^>]*?content=["']([^"']+)["']`,
      "i",
    );
    const m1 = html.match(re1);
    if (m1?.[1]) return m1[1];
    const re2 = new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]*?(?:property|name)=["']${name.replace(/:/g, "\\:")}["']`,
      "i",
    );
    const m2 = html.match(re2);
    if (m2?.[1]) return m2[1];
  }
  return "";
}

const GENERIC_OG = /(?:^|[-_/])og(?:[-_.]|$)|opengraph|twitter[-_]?image|logo|favicon|default[-_]?image|share[-_]?image/i;

async function fetchPageMedia(pageUrl: string): Promise<MediaLinks> {
  const direct = mediaFromText(pageUrl);
  if (direct.imageUrl || direct.videoUrl) return direct;
  if (!isPublicHttpUrl(pageUrl)) return EMPTY_MEDIA;
  let current = pageUrl;
  for (let hop = 0; hop < 4; hop++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4500);
    let res: Response;
    try {
      res = await fetch(current, {
        signal: ctrl.signal,
        redirect: "manual",
        headers: { "user-agent": "Mozilla/5.0 (compatible; Xpert/2.9)", accept: "text/html,application/xhtml+xml" },
      });
    } catch {
      clearTimeout(timer);
      return EMPTY_MEDIA;
    }
    if (res.status >= 300 && res.status < 400) {
      clearTimeout(timer);
      const loc = res.headers.get("location");
      const next = loc ? cleanMediaUrl(loc, current) : "";
      if (!next) return EMPTY_MEDIA;
      current = next;
      continue;
    }
    if (!res.ok) {
      clearTimeout(timer);
      return EMPTY_MEDIA;
    }
    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.startsWith("image/")) {
      clearTimeout(timer);
      return { imageUrl: cleanMediaUrl(current), videoUrl: "", videoPosterUrl: "" };
    }
    if (contentType.startsWith("video/")) {
      clearTimeout(timer);
      return { imageUrl: "", videoUrl: cleanMediaUrl(current), videoPosterUrl: "" };
    }
    if (contentType && !/text\/html|application\/xhtml|text\/plain/.test(contentType)) {
      clearTimeout(timer);
      return EMPTY_MEDIA;
    }
    let html = "";
    try {
      const reader = res.body?.getReader();
      if (reader) {
        const decoder = new TextDecoder();
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          html += decoder.decode(value, { stream: true });
          if (total > 700_000) {
            await reader.cancel().catch(() => undefined);
            break;
          }
        }
      } else {
        html = (await res.text()).slice(0, 700_000);
      }
    } catch {
      clearTimeout(timer);
      return EMPTY_MEDIA;
    }
    clearTimeout(timer);
    const ogImage = cleanMediaUrl(
      metaContent(html, ["og:image:secure_url", "og:image:url", "og:image", "twitter:image:src", "twitter:image"]),
      current,
    );
    const ogVideo = cleanMediaUrl(
      metaContent(html, ["og:video:secure_url", "og:video:url", "og:video", "twitter:player:stream"]),
      current,
    );
    const inPage = mediaFromText(html);
    // 页面封面是站点通用图（og-image/logo 这类）时，正文里的帖子原图更贴题；
    // 封面是这篇内容自己的图时用封面，避免列表页把别的帖子的图安到这条上。
    const imageUrl =
      ogImage && !GENERIC_OG.test(ogImage) ? ogImage : inPage.imageUrl || ogImage;
    const videoUrl =
      ogVideo && (VIDEO_EXT.test(ogVideo) || hostOf(ogVideo) === "video.twimg.com")
        ? ogVideo
        : inPage.videoUrl;
    return {
      imageUrl,
      videoUrl,
      videoPosterUrl: inPage.videoPosterUrl || (videoUrl ? imageUrl : ""),
    };
  }
  return EMPTY_MEDIA;
}

/* 给一批结果补媒体链接：只补靠前的若干条（界面先显示的那些），并发抓、
   失败留空。已经有图的只在缺视频时才再抓页面找视频。 */
async function enrichMedia(results: SearchResult[], limit = 80): Promise<SearchResult[]> {
  const targets = results.slice(0, limit).filter((r) => !r.imageUrl || !r.videoUrl);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(8, targets.length) }, async () => {
    while (cursor < targets.length) {
      const item = targets[cursor];
      cursor += 1;
      if (!item) continue;
      const found = await fetchPageMedia(item.url).catch(() => EMPTY_MEDIA);
      const merged = mergeMedia(
        { imageUrl: item.imageUrl, videoUrl: item.videoUrl, videoPosterUrl: item.videoPosterUrl },
        found,
      );
      item.imageUrl = merged.imageUrl;
      item.videoUrl = merged.videoUrl;
      item.videoPosterUrl = merged.videoPosterUrl || (merged.videoUrl ? merged.imageUrl : "");
    }
  });
  await Promise.allSettled(workers);
  return results;
}

/* 感受到的热度（0-40）：同一条在上百组公开搜索里反复出现、或同一个帖子
   被多个不同页面转载引用，出现得越多分越高，边际递减。只出现一次感受
   不到热度，给 0，不硬加。这不是 X 官方浏览/转发数，界面如实说明。 */
function heatScoreOf(repeatCount: number, mentionCount: number): number {
  const signal = Math.max(0, repeatCount - 1) + Math.max(0, mentionCount);
  if (signal <= 0) return 0;
  return Math.min(40, Math.round(40 * (1 - Math.exp(-signal / 3))));
}

/* 旧待确认条目的 relevance 是旧贴合度（0-100，契合+新鲜混在一起）；
   新综合分里契合+新鲜最多 60、热度另算。满额换位比较时把旧分按 0.6
   折算到新尺度（热度未知按 0），免得旧条目凭旧尺度永远换不掉。 */
function comparableScore(row: { relevance: number; fitScore: number; freshnessScore: number; heatScore: number }): number {
  if (row.fitScore + row.freshnessScore + row.heatScore > 0) return row.relevance;
  return Math.round(row.relevance * 0.6);
}

type SearchRun = { results: SearchResult[]; queryCount: number; failedCount: number };

/*
 * 分批搜，不要一次把上百组查询全砸出去：V1.3 扩到搜账号约 72 组、
 * 找内容约 120 组后，用户在手机上搜「人工智能」搜X账号得到 0 个
 * （沙箱同一查询能整理出 722 个账号，说明不是话题没账号，而是那一轮
 * 在真实环境里整批没拿到结果）。一次全并行容易撞上搜索服务的限流，
 * 失败又被 allSettled 静默吞掉，最后只剩一个误导人的「0 个」。
 * 改为每批 24 组、失败的组自动重试一次；整轮还是 0 条时，再用
 * 最核心的几组查询慢慢重试一轮，绝不把服务没返回说成「没搜到」。
 */
async function runQueriesBatched(
  ctx: Ctx,
  queries: { q: string; lang: string }[],
): Promise<{ outcomes: PromiseSettledResult<Awaited<ReturnType<typeof ctx.tool.web_search>>>[]; failedCount: number }> {
  const outcomes: PromiseSettledResult<Awaited<ReturnType<typeof ctx.tool.web_search>>>[] = [];
  const batchSize = 24;
  for (let i = 0; i < queries.length; i += batchSize) {
    const batch = queries.slice(i, i + batchSize);
    const settled = await Promise.allSettled(
      batch.map((item) => ctx.tool.web_search(item.q, { language_code: item.lang })),
    );
    // 这一批里失败的组，隔一下单独重试一次
    for (let j = 0; j < settled.length; j++) {
      const outcome = settled[j];
      const item = batch[j];
      if (outcome && outcome.status === "rejected" && item) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        try {
          settled[j] = {
            status: "fulfilled",
            value: await ctx.tool.web_search(item.q, { language_code: item.lang }),
          };
        } catch (error) {
          settled[j] = { status: "rejected", reason: error };
        }
      }
    }
    outcomes.push(...settled);
  }
  return { outcomes, failedCount: outcomes.filter((o) => o.status === "rejected").length };
}

async function runSearchDetailed(
  ctx: Ctx,
  query: string,
  mode: z.infer<typeof modeSchema>,
): Promise<SearchRun> {
  // 找内容和搜账号都先展开话题（英文名/缩写/子方向），账号动态不用
  const isHandleQuery = /^@[A-Za-z0-9_]{1,15}$/.test(query.trim());
  const expansion =
    mode === "account" || (mode === "all" && isHandleQuery)
      ? undefined
      : await expandTopic(ctx, query.trim().replace(/^@/, ""));
  const queries = buildQueries(query, mode, expansion);
  let { outcomes: settled, failedCount } = await runQueriesBatched(ctx, queries);
  const countSchema = z.object({ results: z.array(z.unknown()) });
  const countRaw = (list: typeof settled) =>
    list.reduce((sum, o) => {
      if (o.status !== "fulfilled") return sum;
      const parsed = countSchema.safeParse(o.value.content);
      return sum + (parsed.success ? parsed.data.results.length : 0);
    }, 0);
  if (countRaw(settled) === 0) {
    // 整轮一条都没回来：多半是限流或服务抖动，不是话题没内容。
    // 等一下，用最核心的几组查询再慢慢搜一轮。
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const topic = query.trim().replace(/^@/, "");
    const en = expansion?.english || (hasCjk(topic) ? "" : topic);
    const core: { q: string; lang: string }[] =
      mode === "accounts"
        ? [
            { q: `${topic} 推特账号推荐 值得关注`, lang: "zh" },
            { q: `中文推特 ${topic} 博主 账号`, lang: "zh" },
            { q: `${topic} X 热门帖子 热推`, lang: "zh" },
            ...(en
              ? [
                  { q: `${en} X Twitter accounts to follow`, lang: "en" },
                  { q: `best ${en} accounts on X Twitter`, lang: "en" },
                  { q: `${en} trending tweets X`, lang: "en" },
                ]
              : []),
          ]
        : [
            { q: `${topic} X Twitter`, lang: hasCjk(topic) ? "zh" : "en" },
            { q: `${topic} X 热门帖子`, lang: "zh" },
            { q: `${topic} 推特 热推`, lang: "zh" },
            ...(en && en !== topic
              ? [
                  { q: `${en} X Twitter post`, lang: "en" },
                  { q: `${en} trending tweets X`, lang: "en" },
                ]
              : []),
          ];
    const retry = await runQueriesBatched(ctx, core);
    if (countRaw(retry.outcomes) > 0) {
      settled = retry.outcomes;
      failedCount = retry.failedCount;
    } else {
      failedCount += retry.failedCount;
    }
  }
  const results = parseSearchOutcomes(settled);
  // 热门话题/中文热点：感受到的热度高的排前面（多处反复出现/被转载的
  // 优先），同热度再按搜索排名。其他模式保持原帖在前、排名顺序。
  if (mode === "trending" || mode === "chinese") {
    results.sort((a, b) => b.heatScore - a.heatScore || a.rank - b.rank);
  }
  // 给靠前的结果补图片/视频链接（只补链接，抓不到留空不挡搜索结果）
  await enrichMedia(results, 80);
  return { results, queryCount: queries.length, failedCount };
}

/* 把一批公开搜索的原始返回整理成结果列表（去重、分类、提取账号），
   主动搜索和兴趣点按账号范围定向搜共用。 */
function parseSearchOutcomes(
  settled: PromiseSettledResult<Awaited<ReturnType<Ctx["tool"]["web_search"]>>>[],
): SearchResult[] {
  const byUrl = new Map<string, SearchResult>();
  // 热度信号：同一链接在多少组搜索里反复出现；同一个帖子被多少个不同
  // 页面转载引用。去重时把这些次数记下来，算「感受到的热度」。
  const occurrences = new Map<string, number>();
  const statusMentionPages = new Map<string, Set<string>>();
  const rawSchema = z.object({
    results: z.array(
      z.object({
        title: z.string(),
        url: z.string().nullable(),
        source: z.string().nullable(),
        snippet: z.string().nullable(),
        published_at: z.string().nullable(),
        last_updated_raw: z.string().nullable(),
        rank: z.number(),
      }),
    ),
  });
  for (const outcome of settled) {
    if (outcome.status !== "fulfilled") continue;
    const parsed = rawSchema.safeParse(outcome.value.content);
    if (!parsed.success) continue;
    for (const r of parsed.data.results) {
      if (!r.url) continue;
      const key = urlKey(r.url);
      occurrences.set(key, (occurrences.get(key) ?? 0) + 1);
      for (const match of `${r.url} ${r.title} ${r.snippet ?? ""}`.matchAll(
        /(?:x\.com|twitter\.com)\/[A-Za-z0-9_]{1,15}\/status\/(\d{15,})/gi,
      )) {
        const statusId = match[1];
        if (!statusId) continue;
        const pages = statusMentionPages.get(statusId) ?? new Set<string>();
        pages.add(key);
        statusMentionPages.set(statusId, pages);
      }
      const existing = byUrl.get(key);
      if (existing) {
        // 重复出现的那次可能带媒体链接或更靠前的排名，补上不丢
        const media = mediaFromText(`${r.url} ${r.title} ${r.snippet ?? ""}`);
        const merged = mergeMedia(
          { imageUrl: existing.imageUrl, videoUrl: existing.videoUrl, videoPosterUrl: existing.videoPosterUrl },
          media,
        );
        existing.imageUrl = merged.imageUrl;
        existing.videoUrl = merged.videoUrl;
        existing.videoPosterUrl = merged.videoPosterUrl;
        existing.rank = Math.min(existing.rank, r.rank);
        continue;
      }
      const snippet = cleanSnippet(r.snippet);
      // 从未截断的原始摘要里提取账号：清单文章后半段提到的账号不能丢
      const handles = extractHandles(`${r.title} ${r.snippet ?? ""} ${r.url}`);
      const urlHandle = handleFromUrl(r.url);
      const handle = urlHandle ?? handles[0] ?? null;
      const media = mediaFromText(`${r.url} ${r.title} ${r.snippet ?? ""}`);
      byUrl.set(key, {
        title: r.title.trim() || r.url,
        url: r.url,
        source: (r.source ?? hostOf(r.url)).replace(/^www\./, ""),
        snippet,
        kind: classify(r.url),
        handle,
        handles,
        publishedLabel: r.last_updated_raw ?? r.published_at ?? "",
        rank: r.rank,
        imageUrl: media.imageUrl,
        videoUrl: media.videoUrl,
        videoPosterUrl: media.videoPosterUrl || (media.videoUrl ? media.imageUrl : ""),
        heatScore: 0,
        repeatCount: 1,
      });
    }
  }
  for (const [key, result] of byUrl) {
    const repeatCount = occurrences.get(key) ?? 1;
    result.repeatCount = repeatCount;
    // 这条本身是原帖时，那个帖子被多少个不同页面转载引用也算热度信号
    // （减掉自己这一页）。
    let mentions = 0;
    for (const match of result.url.matchAll(/\/status\/(\d{15,})/g)) {
      const pages = match[1] ? statusMentionPages.get(match[1]) : undefined;
      if (pages) mentions = Math.max(mentions, Math.max(0, pages.size - 1));
    }
    result.heatScore = heatScoreOf(repeatCount, mentions);
  }
  const kindOrder: Record<string, number> = { x_post: 0, aggregator: 1, report: 2, manual: 3 };
  // 上限别再卡住结果：查询扩到约 120 组后热门话题能合并出几百条，
  // 上限放到 800；界面分批显示，不一次渲染几百张卡片。
  return [...byUrl.values()]
    .sort((a, b) => (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9) || a.rank - b.rank)
    .slice(0, 800);
}

async function runSearch(ctx: Ctx, query: string, mode: z.infer<typeof modeSchema>): Promise<SearchResult[]> {
  return (await runSearchDetailed(ctx, query, mode)).results;
}

/* 账号范围限定为已关注账号时：逐个账号带兴趣点搜索词定向搜，
   只收这些账号自己发布的内容（他们的 X 原帖、聚合站上的账号页），
   别人提到他们、报道引用他们的不算「从这些账号获取」。
   每轮最多查 60 个账号（每账号 4 组查询），超出的下一轮再说并在结果里注明。 */
const MAX_FOLLOWED_ACCOUNTS_PER_ROUND = 60;
async function searchFollowedAccounts(
  ctx: Ctx,
  handles: string[],
  keywords: string,
  timeRange: InterestTimeRange,
): Promise<{ results: SearchResult[]; searchedHandles: string[] }> {
  const searchedHandles = handles.slice(0, MAX_FOLLOWED_ACCOUNTS_PER_ROUND);
  const recentHint =
    timeRange === "last_1h" || timeRange === "last_6h" || timeRange === "last_1d"
      ? " latest today"
      : "";
  const queries: { q: string; lang: string }[] = [];
  for (const handle of searchedHandles) {
    queries.push(
      { q: `@${handle} ${keywords} X Twitter${recentHint}`, lang: "en" },
      { q: `site:x.com/${handle}/status ${keywords}`, lang: "en" },
      { q: `"x.com/${handle}/status" ${keywords}`, lang: "en" },
      { q: `@${handle} ${keywords} 推特 最新`, lang: "zh" },
    );
  }
  const { outcomes } = await runQueriesBatched(ctx, queries);
  const allowed = new Set(searchedHandles.map((h) => h.toLowerCase()));
  const parsed = parseSearchOutcomes(outcomes);
  // 公开搜索很少直接返回原帖链接，更多是聚合页/报道在正文里引用原帖链接：
  // 把限定账号自己的原帖链接提取出来作为候选（发帖时间可按帖子 ID 算准），
  // 报道本身不收。帖子 ID 至少 15 位，截断的半截 ID 不算。
  const extracted: SearchResult[] = [];
  const extractedKeys = new Set<string>();
  for (const r of parsed) {
    for (const match of `${r.url} ${r.title} ${r.snippet}`.matchAll(
      /(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,15})\/status\/(\d{15,})/gi,
    )) {
      const handle = match[1];
      const statusId = match[2];
      if (!handle || !statusId || !allowed.has(handle.toLowerCase())) continue;
      const url = `https://x.com/${handle}/status/${statusId}`;
      const key = urlKey(url);
      if (extractedKeys.has(key)) continue;
      extractedKeys.add(key);
      extracted.push({
        title: r.kind === "x_post" ? r.title : `@${handle} 的帖子 · ${r.title}`,
        url,
        source: "x.com",
        snippet: r.snippet,
        kind: "x_post",
        handle,
        handles: [handle],
        publishedLabel: "",
        rank: r.rank,
        imageUrl: r.imageUrl,
        videoUrl: r.videoUrl,
        videoPosterUrl: r.videoPosterUrl,
        heatScore: r.heatScore,
        repeatCount: r.repeatCount,
      });
    }
  }
  const ownPages = parsed.filter((r) => {
    if (r.kind === "report" || r.kind === "manual") return false;
    if (extractedKeys.has(urlKey(r.url))) return false;
    const urlHandle = handleFromUrl(r.url);
    if (urlHandle && allowed.has(urlHandle.toLowerCase())) return true;
    return r.kind === "x_post" && r.handle !== null && allowed.has(r.handle.toLowerCase());
  });
  return { results: [...extracted, ...ownPages], searchedHandles };
}

const NON_ACCOUNT_HANDLES = new Set([
  "x",
  "twitter",
  "youtube",
  "instagram",
  "facebook",
  "gmail",
  "outlook",
  "hotmail",
  "yahoo",
  "example",
  "username",
  "handle",
  "user",
  "someone",
  "everyone",
  "home",
  "explore",
  "search",
  "settings",
  "notifications",
  "messages",
]);

/*
 * 从一批公开搜索结果里整理账号：原帖/聚合页的主账号权重最高，
 * 报道或帖子里提到的 @账号也算一条线索。按出现次数与出处强弱排序，
 * 这只是“这批公开结果里常出现”的整理，不代表粉丝数或官方推荐。
 */
function deriveAccounts(results: SearchResult[], query: string): DiscoveredAccount[] {
  const queryHandle = query.trim().replace(/^@/, "").toLowerCase();
  const byHandle = new Map<
    string,
    { account: DiscoveredAccount; score: number; sampleScore: number }
  >();

  const addEvidence = (handle: string, result: SearchResult, weight: number) => {
    const clean = handle.replace(/^@/, "").trim();
    const key = clean.toLowerCase();
    if (!/^[A-Za-z0-9_]{2,15}$/.test(clean) || /^[0-9]+$/.test(clean)) return;
    if (NON_ACCOUNT_HANDLES.has(key) || key === queryHandle) return;
    const score = weight + Math.max(0, 8 - result.rank) * 0.1;
    const existing = byHandle.get(key);
    if (!existing) {
      byHandle.set(key, {
        score,
        sampleScore: score,
        account: {
          handle: clean,
          profileUrl: `https://x.com/${clean}`,
          evidenceCount: 1,
          sampleTitle: result.title,
          sampleUrl: result.url,
          sampleSnippet: result.snippet,
          sampleKind: result.kind,
          publishedLabel: result.publishedLabel,
        },
      });
      return;
    }
    existing.score += score;
    existing.account.evidenceCount += 1;
    if (score > existing.sampleScore) {
      existing.sampleScore = score;
      existing.account.sampleTitle = result.title;
      existing.account.sampleUrl = result.url;
      existing.account.sampleSnippet = result.snippet;
      existing.account.sampleKind = result.kind;
      existing.account.publishedLabel = result.publishedLabel;
    }
  };

  for (const result of results) {
    const primaryWeight = result.kind === "x_post" ? 6 : result.kind === "aggregator" ? 4 : 2;
    if (result.handle) addEvidence(result.handle, result, primaryWeight);
    for (const handle of result.handles) {
      if (result.handle && handle.toLowerCase() === result.handle.toLowerCase()) continue;
      addEvidence(handle, result, 1);
    }
  }

  return [...byHandle.values()]
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.account.evidenceCount - a.account.evidenceCount ||
        a.account.handle.localeCompare(b.account.handle),
    )
    // 上限别卡住账号数：出处扩到 800 条后能整理出的账号更多，放到 800，
    // 界面先显示前 30 个、点一下再多显示一批。
    .slice(0, 800)
    .map((entry) => entry.account);
}

function itemOut(row: typeof schema.savedItems.$inferSelect): z.infer<typeof savedItemSchema> {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    source: row.source,
    snippet: row.snippet,
    kind: row.kind,
    handle: row.handle,
    tags: row.tags,
    status: row.status,
    note: row.note,
    originQuery: row.originQuery,
    publishedLabel: row.publishedLabel,
    imageUrl: row.imageUrl,
    videoUrl: row.videoUrl,
    videoPosterUrl: row.videoPosterUrl,
    fitScore: row.fitScore,
    freshnessScore: row.freshnessScore,
    heatScore: row.heatScore,
    insertedAt: row.insertedAt.toISOString(),
    insertedBy: row.insertedBy,
    insertSource: row.insertSource,
    userConfirmed: row.confirmStatus === "confirmed",
    confirmStatus: row.confirmStatus,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const okResponse = z.object({ ok: z.literal(true) });

/* ---------- 已存信息统一视图：我搜的 + Muse 搜的 + 手动加入的 ---------- */

const infoFilterFields = {
  keyword: z.string().max(200).default(""),
  source: z.enum(["all", "mine", "user", "claude", "manual"]).default("all"),
  kind: z.enum(["all", "x_post", "aggregator", "report", "manual"]).default("all"),
  status: z.enum(["all", "new", "todo", "important", "done"]).default("all"),
  tag: z.string().max(100).default(""),
  timeRange: z.enum(["all", "today", "week", "month"]).default("all"),
  sort: z.enum(["newest", "oldest", "important", "handle", "kind"]).default("newest"),
  pendingOnly: z.boolean().default(false),
};

const infoEntrySchema = z.object({
  entryType: z.enum(["saved", "hit"]),
  id: z.number(),
  title: z.string(),
  url: z.string(),
  source: z.string(),
  snippet: z.string(),
  kind: kindSchema,
  handle: z.string().nullable(),
  tags: z.string(),
  status: z.enum(["new", "todo", "important", "done"]),
  note: z.string(),
  originLabel: z.string(),
  sourceType: z.enum(["mine", "claude", "manual"]),
  refineReason: z.string(),
  relevance: z.number(),
  fitScore: z.number(),
  freshnessScore: z.number(),
  heatScore: z.number(),
  imageUrl: z.string(),
  videoUrl: z.string(),
  videoPosterUrl: z.string(),
  publishedLabel: z.string(),
  insertedAt: z.string(),
  insertedBy: insertedBySchema,
  insertSource: insertSourceSchema,
  insertLabel: z.string(),
  userConfirmed: z.boolean(),
  confirmStatus: confirmStatusSchema,
  confirmLabel: z.string(),
  createdAt: z.string(),
});

type InfoEntry = z.infer<typeof infoEntrySchema>;
type InfoFilter = {
  keyword: string;
  source: "all" | "mine" | "user" | "claude" | "manual";
  kind: "all" | z.infer<typeof kindSchema>;
  status: "all" | "new" | "todo" | "important" | "done";
  tag: string;
  timeRange: "all" | "today" | "week" | "month";
  sort: "newest" | "oldest" | "important" | "handle" | "kind";
  pendingOnly?: boolean;
};

async function loadInfoEntries(ctx: Ctx): Promise<InfoEntry[]> {
  const db = ctx.db<typeof schema>();
  const [items, hits, interests] = await Promise.all([
    db.select().from(schema.savedItems),
    db.select().from(schema.interestHits).where(and(eq(schema.interestHits.status, "new"), eq(schema.interestHits.confirmStatus, "pending"))),
    db.select().from(schema.interests),
  ]);
  const interestTitle = new Map(interests.map((i) => [i.id, i.title]));
  const entries: InfoEntry[] = [];
  for (const item of items) {
    if (item.confirmStatus === "to_delete") continue;
    const fromClaude = item.insertedBy === "muse";
    const sourceType =
      item.insertSource === "user_manual" || item.kind === "manual"
        ? "manual"
        : fromClaude
          ? "claude"
          : "mine";
    entries.push({
      entryType: "saved",
      id: item.id,
      title: item.title,
      url: item.url,
      source: item.source,
      snippet: item.snippet,
      kind: item.kind,
      handle: item.handle,
      tags: item.tags,
      status: item.status,
      note: item.note,
      originLabel: item.originQuery
        ? fromClaude
          ? item.insertSource === "muse_offline"
            ? `Muse 搜集 · ${item.originQuery}`
            : item.insertSource === "muse_watch"
              ? `关注账号新帖自动存入 · ${item.originQuery}`
              : `${INSERT_SOURCE_LABEL[item.insertSource] ?? "Muse存入"} · 搜索「${item.originQuery}」`
          : `我搜索「${item.originQuery}」`
        : item.kind === "manual"
          ? "手动加入"
          : "我收藏的",
      sourceType,
      refineReason: "",
      relevance: item.fitScore + item.freshnessScore + item.heatScore,
      fitScore: item.fitScore,
      freshnessScore: item.freshnessScore,
      heatScore: item.heatScore,
      imageUrl: item.imageUrl,
      videoUrl: item.videoUrl,
      videoPosterUrl: item.videoPosterUrl,
      publishedLabel: item.publishedLabel,
      insertedAt: item.insertedAt.toISOString(),
      insertedBy: item.insertedBy,
      insertSource: item.insertSource,
      insertLabel: INSERT_SOURCE_LABEL[item.insertSource] ?? "来源未记录",
      userConfirmed: item.confirmStatus === "confirmed",
      confirmStatus: item.confirmStatus,
      confirmLabel: CONFIRM_STATUS_LABEL[item.confirmStatus],
      createdAt: item.createdAt.toISOString(),
    });
  }
  for (const hit of hits) {
    entries.push({
      entryType: "hit",
      id: hit.id,
      title: hit.title,
      url: hit.url,
      source: hit.source,
      snippet: hit.snippet,
      kind: hit.kind,
      handle: hit.handle,
      tags: "",
      status: "new",
      note: "",
      originLabel: `Muse 按兴趣点「${interestTitle.get(hit.interestId) ?? ""}」提炼搜集`,
      sourceType: "claude",
      refineReason: hit.refineReason,
      relevance: hit.relevance,
      fitScore: hit.fitScore,
      freshnessScore: hit.freshnessScore,
      heatScore: hit.heatScore,
      imageUrl: hit.imageUrl,
      videoUrl: hit.videoUrl,
      videoPosterUrl: hit.videoPosterUrl,
      publishedLabel: hit.publishedLabel,
      insertedAt: hit.insertedAt.toISOString(),
      insertedBy: hit.insertedBy,
      insertSource: hit.insertSource,
      insertLabel: INSERT_SOURCE_LABEL[hit.insertSource] ?? "Muse 离线搜集推荐存入",
      userConfirmed: false,
      confirmStatus: hit.confirmStatus,
      confirmLabel: CONFIRM_STATUS_LABEL[hit.confirmStatus],
      createdAt: hit.createdAt.toISOString(),
    });
  }
  return entries;
}

function filterEntries(entries: InfoEntry[], f: InfoFilter): InfoEntry[] {
  const now = Date.now();
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const cutoff =
    f.timeRange === "today"
      ? dayStart.getTime()
      : f.timeRange === "week"
        ? now - 7 * 24 * 3600 * 1000
        : f.timeRange === "month"
          ? now - 30 * 24 * 3600 * 1000
          : 0;
  const kw = f.keyword.trim().toLowerCase();
  const out = entries.filter((e) => {
    if (f.pendingOnly && e.confirmStatus !== "pending") return false;
    if (f.source === "user") {
      if (e.sourceType !== "mine" && e.sourceType !== "manual") return false;
    } else if (f.source !== "all" && e.sourceType !== f.source) return false;
    if (f.kind !== "all" && e.kind !== f.kind) return false;
    if (f.status !== "all" && e.status !== f.status) return false;
    if (cutoff && new Date(e.insertedAt).getTime() < cutoff) return false;
    if (f.tag && !e.tags.split(/[,，\s]+/).filter(Boolean).includes(f.tag)) return false;
    if (kw) {
      const hay = `${e.title} ${e.snippet} ${e.handle ?? ""} ${e.tags} ${e.note} ${e.source} ${e.originLabel}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
  const statusOrder: Record<string, number> = { important: 0, new: 1, todo: 2, done: 3 };
  const kindOrder: Record<string, number> = { x_post: 0, aggregator: 1, report: 2, manual: 3 };
  const byNewest = (a: InfoEntry, b: InfoEntry) =>
    new Date(b.insertedAt).getTime() - new Date(a.insertedAt).getTime();
  switch (f.sort) {
    case "oldest":
      out.sort((a, b) => -byNewest(a, b));
      break;
    case "important":
      out.sort((a, b) => (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9) || byNewest(a, b));
      break;
    case "handle":
      out.sort((a, b) => (a.handle ?? "￿").localeCompare(b.handle ?? "￿") || byNewest(a, b));
      break;
    case "kind":
      out.sort((a, b) => (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9) || byNewest(a, b));
      break;
    default:
      out.sort(byNewest);
  }
  return out;
}

const KIND_LABEL_SERVER: Record<string, string> = {
  x_post: "X 原帖",
  aggregator: "帖子聚合",
  report: "相关报道",
  manual: "手动加入",
};
const STATUS_LABEL_SERVER: Record<string, string> = {
  new: "新搜集",
  todo: "待看",
  important: "重要",
  done: "已研究",
};


/* ---------- 离线搜集的提炼关卡：大范围搜 → 按设定上限提炼保留 ----------
   每个兴趣点有自己的提炼条数上限（refineLimit，默认 50）：过滤后候选
   不超过上限就全放进离线搜集箱；超过上限就提炼打分，删掉质量不高的，
   只留上限条数，绝不把几千条未提炼的结果全插进数据库。待确认满额时
   不停更：新条目分数比该兴趣点待确认里最低分的还高，就换掉最低分那条
   （被换掉的按待删除处理、同一链接不再重复推荐），留下的始终是目前
   分数最高的那批；不高于最低分的就不进来。
   综合分 100 = 契合 40 + 新鲜有用 20 + 感受到的热度 40。光契合、没什么
   人关注的信息意义不大，契合只给 40；热度是这条在公开搜索里反复出现、
   被多处转载的间接热度（按出现次数算，见 heatScoreOf），不是 X 官方
   浏览/转发数；感受不到热度就只按契合和新鲜有用算，不硬加。
   提炼打分分批进行（每批 40 条）：模型只打契合和新鲜有用，热度由
   出现次数直接算，不让模型猜。 */
type RefinedPick = {
  result: SearchResult;
  reason: string;
  relevance: number;
  fitScore: number;
  freshnessScore: number;
  heatScore: number;
};

async function scoreCandidates(
  ctx: Ctx,
  interest: { title: string; keywords: string; note: string; scopeTerms?: string[] },
  candidates: SearchResult[],
): Promise<{ ok: boolean; picks: RefinedPick[] }> {
  const chunks: SearchResult[][] = [];
  for (let i = 0; i < candidates.length; i += 40) chunks.push(candidates.slice(i, i + 40));
  const settled = await Promise.allSettled(
    chunks.map(async (chunk) => {
      const lines = chunk
        .map((r, i) => {
          const who = r.handle ? `@${r.handle}` : r.source;
          const kindLabel = r.kind === "x_post" ? "X原帖" : r.kind === "aggregator" ? "帖子聚合" : "相关报道";
          const heatNote =
            r.heatScore > 0
              ? `，在公开搜索里反复出现 ${r.repeatCount} 次、感受到的热度 ${r.heatScore}/40`
              : "，在公开搜索里只出现一次、没感受到热度";
          return `[${i + 1}] ${r.title}（${who}，${kindLabel}${r.publishedLabel ? `，${r.publishedLabel}` : ""}${heatNote}）\n摘要：${r.snippet || "（无摘要）"}`;
        })
        .join("\n\n");
      const out = await ctx.inference.complete(
        `用户在 Xpert 里录了一个兴趣点：「${interest.title}」（搜索词：${interest.keywords}${interest.note ? `；想了解：${interest.note}` : ""}${interest.scopeTerms && interest.scopeTerms.length > 0 ? `；限定只收同时涉及这些兴趣点的内容：${interest.scopeTerms.join("、")}` : ""}）。下面是 Muse 在用户离线时大范围搜到的 ${chunk.length} 条候选信息。请你提炼打分，每条打两个分：契合分（0-40）——与这个兴趣点真正贴合、具体的分高，重复的、广告营销的、泛泛而谈没具体内容的、与兴趣点关系不大的分低${interest.scopeTerms && interest.scopeTerms.length > 0 ? "；不涉及限定兴趣点的契合分要低（16 分以下）" : ""}；新鲜有用分（0-20）——有新信息或新观点、用户回来时值得看的分高，旧闻、重复已知内容的分低。热度分不用你打：每条标注的「感受到的热度」是它在公开搜索里反复出现、被多处转载算出来的（满分 40），系统会加上去；你写保留理由时可以提到它多处出现、很多人关注，但不要编造浏览量、转发数这类没有给出的数据。每条都要给分，并写一句话要点和为什么值得（或不值得）留给用户看。只依据下面候选条目的标题和摘要判断，不要补充条目之外的事实。\n\n${lines}`,
        {
          schema: z.object({
            scores: z
              .array(
                z.object({
                  index: z.number().int().describe("候选编号，从 1 开始"),
                  summary: z.string().describe("一句话要点：这条说了什么新东西"),
                  reason: z.string().describe("为什么这条对这个兴趣点有用、值得用户回来时看"),
                  fitScore: z.number().int().min(0).max(40).describe("契合分 0-40：与兴趣点多贴合"),
                  freshnessScore: z.number().int().min(0).max(20).describe("新鲜有用分 0-20：多新、多值得看"),
                }),
              )
              .max(chunk.length),
          }),
          timeout_secs: 120,
        },
      );
      const seen = new Set<number>();
      const picks: RefinedPick[] = [];
      for (const score of out.scores) {
        const result = chunk[score.index - 1];
        if (!result || seen.has(score.index)) continue;
        seen.add(score.index);
        const fitScore = Math.max(0, Math.min(40, score.fitScore));
        const freshnessScore = Math.max(0, Math.min(20, score.freshnessScore));
        const heatScore = Math.max(0, Math.min(40, result.heatScore));
        picks.push({
          result,
          reason: `${score.summary.trim()}（为什么留给你：${score.reason.trim()}）`.slice(0, 500),
          relevance: fitScore + freshnessScore + heatScore,
          fitScore,
          freshnessScore,
          heatScore,
        });
      }
      return picks;
    }),
  );
  const picks = settled.flatMap((o) => (o.status === "fulfilled" ? o.value : []));
  picks.sort(
    (a, b) =>
      b.relevance - a.relevance ||
      b.heatScore - a.heatScore ||
      (publishedAtMs(b.result) ?? 0) - (publishedAtMs(a.result) ?? 0) ||
      a.result.rank - b.result.rank,
  );
  return { ok: picks.length > 0, picks };
}

export const Actions = {
  getState: defineAction({
    description: "读取 Xpert 的全部本地数据：已存信息、研究主题、关注账号列表、搜索历史、兴趣点和离线搜集箱里的新结果。话题就是兴趣点，没有单独的关注话题。",
    request: z.object({}),
    response: z.object({
      items: z.array(savedItemSchema),
      topics: z.array(
        z.object({
          id: z.number(),
          title: z.string(),
          question: z.string(),
          brief: z.string(),
          itemIds: z.array(z.number()),
          createdAt: z.string(),
          updatedAt: z.string(),
        }),
      ),
      watchlist: z.array(
        z.object({
          id: z.number(),
          kind: z.enum(["account", "keyword"]),
          value: z.string(),
          lastSearchedAt: z.string().nullable(),
          autoSaveNewPosts: z.boolean(),
          lastAutoCheckedAt: z.string().nullable(),
          autoSavedCount: z.number(),
          createdAt: z.string(),
        }),
      ),
      history: z.array(
        z.object({
          id: z.number(),
          query: z.string(),
          mode: z.string(),
          resultCount: z.number(),
          createdAt: z.string(),
        }),
      ),
      interests: z.array(interestSchema),
      hits: z.array(hitSchema),
      views: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          config: z.string(),
          createdAt: z.string(),
        }),
      ),
      // 确认三态计数：待确认（AI精选等用户确认）/待删除（已标记、定期清理，清理前可恢复）
      confirmCounts: z.object({ pending: z.number(), toDelete: z.number(), pendingCap: z.number() }),
      markedForDeletion: z.array(
        z.object({
          entryType: z.enum(["saved", "hit"]),
          id: z.number(),
          title: z.string(),
          insertedAt: z.string(),
          insertLabel: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [items, topics, links, watch, history, interests, hits, views] = await Promise.all([
        db.select().from(schema.savedItems).orderBy(desc(schema.savedItems.id)),
        db.select().from(schema.researchTopics).orderBy(desc(schema.researchTopics.updatedAt)),
        db.select().from(schema.researchItems).orderBy(asc(schema.researchItems.id)),
        db.select().from(schema.watchlist).orderBy(desc(schema.watchlist.id)),
        db.select().from(schema.searchHistory).orderBy(desc(schema.searchHistory.id)).limit(50),
        db.select().from(schema.interests).orderBy(desc(schema.interests.id)),
        db.select().from(schema.interestHits).orderBy(desc(schema.interestHits.id)).limit(300),
        db.select().from(schema.savedViews).orderBy(asc(schema.savedViews.id)),
      ]);
      const interestTitle = new Map(interests.map((i) => [i.id, i.title]));
      const visibleItems = items.filter((i) => i.confirmStatus !== "to_delete");
      const visibleItemIds = new Set(visibleItems.map((i) => i.id));
      // 离线搜集箱按综合分从高到低排：满额时留下的始终是分数最高的那批，
      // 用户先看到最值得确认的。
      const pendingHits = hits
        .filter((h) => h.status === "new" && h.confirmStatus === "pending")
        .sort((a, b) => comparableScore(b) - comparableScore(a) || b.id - a.id);
      const markedSaved = items.filter((i) => i.confirmStatus === "to_delete");
      const markedHits = hits.filter((h) => h.status === "new" && h.confirmStatus === "to_delete");
      return {
        items: visibleItems.map(itemOut),
        topics: topics.map((t) => ({
          id: t.id,
          title: t.title,
          question: t.question,
          brief: t.brief,
          itemIds: links.filter((l) => l.topicId === t.id && visibleItemIds.has(l.itemId)).map((l) => l.itemId),
          createdAt: t.createdAt.toISOString(),
          updatedAt: t.updatedAt.toISOString(),
        })),
        watchlist: watch.filter((w) => w.kind === "account").map((w) => ({
          id: w.id,
          kind: w.kind,
          value: w.value,
          lastSearchedAt: w.lastSearchedAt ? w.lastSearchedAt.toISOString() : null,
          autoSaveNewPosts: w.autoSaveNewPosts,
          lastAutoCheckedAt: w.lastAutoCheckedAt ? w.lastAutoCheckedAt.toISOString() : null,
          autoSavedCount: w.autoSavedCount,
          createdAt: w.createdAt.toISOString(),
        })),
        history: history.map((h) => ({
          id: h.id,
          query: h.query,
          mode: h.mode,
          resultCount: h.resultCount,
          createdAt: h.createdAt.toISOString(),
        })),
        interests: interests.map((i) => ({
          id: i.id,
          title: i.title,
          keywords: i.keywords,
          note: i.note,
          mode: i.mode,
          refineLimit: i.refineLimit,
          collectIntervalHours: i.collectIntervalHours,
          timeRange: i.timeRange,
          timeStart: i.timeStart,
          accountScope: i.accountScope,
          accountHandles: parseAccountHandles(i.accountHandles),
          scopeInterestTitles: parseAccountHandles(i.scopeInterestTitles),
          enabled: i.enabled,
          collectSelected: i.collectSelected,
          lastSearchedAt: i.lastSearchedAt ? i.lastSearchedAt.toISOString() : null,
          lastFoundCount: i.lastFoundCount,
          totalFoundCount: i.totalFoundCount,
          newCount: pendingHits.filter((h) => h.interestId === i.id).length,
          createdAt: i.createdAt.toISOString(),
          updatedAt: i.updatedAt.toISOString(),
        })),
        hits: pendingHits
          .map((h) => ({
            id: h.id,
            interestId: h.interestId,
            interestTitle: interestTitle.get(h.interestId) ?? "",
            title: h.title,
            url: h.url,
            source: h.source,
            snippet: h.snippet,
            kind: h.kind,
            handle: h.handle,
            publishedLabel: h.publishedLabel,
            refineReason: h.refineReason,
            relevance: h.relevance,
            fitScore: h.fitScore,
            freshnessScore: h.freshnessScore,
            heatScore: h.heatScore,
            imageUrl: h.imageUrl,
            videoUrl: h.videoUrl,
            videoPosterUrl: h.videoPosterUrl,
            status: h.status,
            confirmStatus: h.confirmStatus,
            insertedAt: h.insertedAt.toISOString(),
            insertedBy: h.insertedBy,
            insertSource: h.insertSource,
            createdAt: h.createdAt.toISOString(),
          })),
        views: views.map((v) => ({
          id: v.id,
          name: v.name,
          config: v.config,
          createdAt: v.createdAt.toISOString(),
        })),
        confirmCounts: {
          pending:
            pendingHits.length +
            visibleItems.filter((i) => i.insertedBy === "muse" && i.confirmStatus === "pending").length,
          toDelete: markedSaved.length + markedHits.length,
          pendingCap: MAX_PENDING_AI,
        },
        markedForDeletion: [
          ...markedSaved.map((i) => ({
            entryType: "saved" as const,
            id: i.id,
            title: i.title,
            insertedAt: i.insertedAt.toISOString(),
            insertLabel: INSERT_SOURCE_LABEL[i.insertSource] ?? "来源未记录",
          })),
          ...markedHits.map((h) => ({
            entryType: "hit" as const,
            id: h.id,
            title: h.title,
            insertedAt: h.insertedAt.toISOString(),
            insertLabel: INSERT_SOURCE_LABEL[h.insertSource] ?? "Muse 离线搜集推荐存入",
          })),
        ].slice(0, 50),
      };
    },
  }),

  searchX: defineAction({
    description: "用公开网络搜索查找 X 上的公开帖子线索、账号动态与相关报道，不需要登录 X；一次搜索会把话题展开成英文名/缩写/子方向/相关公司产品人物/常用话题标签，中英文上百组不同角度一起搜再合并去重，热门话题找内容通常有几百条。mode=accounts 是「搜X账号」，输入兴趣关键词（如人工智能）搜出常讨论这个话题的账号列表和主页链接（可达几百个），不用关注。结果按 X原帖/帖子聚合/相关报道分类，靠前的结果带图片/视频链接（imageUrl/videoUrl/videoPosterUrl，只存链接）和感受到的热度分 heatScore（0-40，这条在公开搜索里反复出现、被多处转载的间接热度，不是 X 官方数据；热门话题/中文热点模式热度高的排前面）。搜索结果本身不保存，只记搜索历史；只有用户在界面里勾选导入、或明确收藏的，才会存进「已存信息」，避免海量信息撑爆。",
    request: z.object({
      query: z.string().trim().min(1, "先输入要搜的关键词、@账号或话题").max(200),
      mode: modeSchema.default("all"),
      watchId: z.number().int().positive().optional(),
    }),
    response: z.object({
      query: z.string(),
      mode: modeSchema,
      results: z.array(searchResultSchema),
      accounts: z.array(discoveredAccountSchema),
      message: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let results: SearchResult[] = [];
      let message = "";
      let failedCount = 0;
      let queryCount = 0;
      try {
        const run = await runSearchDetailed(ctx, args.query, args.mode);
        results = run.results;
        failedCount = run.failedCount;
        queryCount = run.queryCount;
      } catch {
        message = "这次搜索没成功，搜索服务没返回结果。稍等一下再点一次搜索。";
      }
      const derived = deriveAccounts(results, args.query);
      /*
       * 返回前瘦身：搜「人工智能」账号时整理出 722 个账号 + 220 条出处，
       * 原样返回有 867KB，手机上下载和解析都吃力，还存不进本机记录
       * （刷新就丢）。界面只显示每条结果前几个提到的账号、账号卡片的
       * 出处摘要也只露一小段，所以 handles 只留前 8 个、账号出处摘要
       * 截到 180 字，账号和条数一个不少，体积降到一半以下。
       */
      // 只有「搜X账号」模式界面才展示账号列表；其他模式不带账号返回，
      // 免得几百个账号白白占掉近半体积（全部线索实测 771 条时达 1MB）。
      const accounts =
        args.mode === "accounts"
          ? derived.map((a) => ({
              ...a,
              sampleTitle: a.sampleTitle.slice(0, 200),
              sampleSnippet:
                a.sampleSnippet.length > 180 ? `${a.sampleSnippet.slice(0, 180)}…` : a.sampleSnippet,
            }))
          : [];
      results = results.map((r) => ({ ...r, handles: r.handles.slice(0, 8) }));
      if (!message && results.length === 0) {
        // 大部分查询都失败 = 服务没返回，不能说成话题没内容（人工智能不可能 0 个账号）
        message =
          queryCount > 0 && failedCount >= Math.ceil(queryCount / 2)
            ? "搜索服务这会儿没返回结果（已经自动重试过），不是这个话题没有内容。稍等一下再点一次搜索。"
            : args.mode === "accounts"
              ? "没搜到相关账号。换个说法，或加上英文名再试试，如把「人工智能」换成 AI。"
              : "没搜到相关公开信息。换个说法、加上英文名，或用 @账号 再试试。";
      } else if (!message && args.mode === "accounts" && accounts.length === 0) {
        message = "搜到了相关帖子，但这批结果里没整理出明确的 @账号。换个说法或加上英文名再试试。";
      }
      await db.insert(schema.searchHistory).values({
        query: args.query,
        mode: args.mode,
        resultCount: results.length,
      });
      // Keep only the latest 100 history rows
      const all = await db
        .select({ id: schema.searchHistory.id })
        .from(schema.searchHistory)
        .orderBy(desc(schema.searchHistory.id));
      const stale = all.slice(100).map((r) => r.id);
      if (stale.length > 0) {
        await db.delete(schema.searchHistory).where(inArray(schema.searchHistory.id, stale));
      }
      if (args.watchId) {
        await db
          .update(schema.watchlist)
          .set({ lastSearchedAt: new Date() })
          .where(eq(schema.watchlist.id, args.watchId));
      }
      ctx.invalidateQueries();
      return { query: args.query, mode: args.mode, results, accounts, message };
    },
  }),

  saveItem: defineAction({
    description:
      "把一条搜索结果存进「已存信息」（可带 imageUrl/videoUrl/videoPosterUrl 图片视频链接和分数分项，只存链接不存文件）；同一链接重复收藏时返回已有条目并补上缺的媒体链接。入库时自动记录插入时间和搜索者来源：insertSource 默认 user_search（用户手动搜索后存入）；如果是 Muse 自己在聊天里搜索并存入的，必须传 insertSource=muse_chat，这样之后能把 Muse 存入的单独筛选出来。",
    request: z.object({
      title: z.string().trim().min(1).max(500),
      url: z.string().trim().min(1).max(2000),
      source: z.string().max(200).default(""),
      snippet: z.string().max(4000).default(""),
      kind: kindSchema.default("report"),
      handle: z.string().max(50).nullable().default(null),
      originQuery: z.string().max(200).default(""),
      publishedLabel: z.string().max(100).default(""),
      ...mediaRequestFields,
      insertSource: insertSourceSchema.default("user_search"),
    }),
    response: z.object({ id: z.number(), alreadySaved: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.savedItems)
        .where(eq(schema.savedItems.url, args.url))
        .limit(1);
      const found = existing[0];
      if (found) {
        // 已经存过的条目缺图片/视频链接时，用这次带来的补上，不覆盖已有的
        const media = mediaInsertValues(args);
        const patch: Partial<typeof schema.savedItems.$inferInsert> = {};
        if (!found.imageUrl && media.imageUrl) patch.imageUrl = media.imageUrl;
        if (!found.videoUrl && media.videoUrl) patch.videoUrl = media.videoUrl;
        if (!found.videoPosterUrl && media.videoPosterUrl) patch.videoPosterUrl = media.videoPosterUrl;
        if (found.fitScore + found.freshnessScore + found.heatScore === 0 && media.fitScore + media.freshnessScore + media.heatScore > 0) {
          patch.fitScore = media.fitScore;
          patch.freshnessScore = media.freshnessScore;
          patch.heatScore = media.heatScore;
        }
        if (Object.keys(patch).length > 0) {
          await db.update(schema.savedItems).set(patch).where(eq(schema.savedItems.id, found.id));
          ctx.invalidateQueries();
        }
        return { id: found.id, alreadySaved: true };
      }
      if (confirmStatusOf(args.insertSource) === "pending" && (await pendingAiCount(ctx)) >= MAX_PENDING_AI) {
        throw new Error(`AI精选待确认的已经有 ${MAX_PENDING_AI} 条了，先让用户确认一批（认可留下或设为删除），再存新的推荐，免得待确认越攒越多。`);
      }
      const [inserted] = await db
        .insert(schema.savedItems)
        .values({
          title: args.title,
          url: args.url,
          source: args.source || hostOf(args.url),
          snippet: args.snippet,
          kind: args.kind,
          handle: args.handle,
          originQuery: args.originQuery,
          publishedLabel: args.publishedLabel,
          ...mediaInsertValues(args),
          insertedAt: new Date(),
          insertedBy: insertedByOf(args.insertSource),
          insertSource: args.insertSource,
          userConfirmed: insertedByOf(args.insertSource) !== "muse",
          confirmStatus: confirmStatusOf(args.insertSource),
        })
        .returning();
      if (!inserted) throw new Error("收藏失败，请再试一次。");
      ctx.invalidateQueries();
      return { id: inserted.id, alreadySaved: false };
    },
  }),

  addManualItem: defineAction({
    description: "手动粘贴一个 X 帖子或账号链接（也可以是其他网页链接）存入「已存信息」，自动解析 @账号。",
    request: z.object({
      url: z.string().trim().min(1, "先粘贴链接").max(2000),
      title: z.string().trim().max(500).default(""),
      note: z.string().max(4000).default(""),
      tags: z.string().max(300).default(""),
    }),
    response: z.object({ id: z.number(), alreadySaved: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let url = args.url;
      if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return { id: 0, alreadySaved: false, message: "这个链接看起来不对，请检查后再粘贴。" };
      }
      const existing = await db
        .select()
        .from(schema.savedItems)
        .where(eq(schema.savedItems.url, url))
        .limit(1);
      const found = existing[0];
      if (found) return { id: found.id, alreadySaved: true, message: "这条已经存好了，在「已存信息」里。" };
      const handle = handleFromUrl(url);
      // 手动粘贴的链接也补图片/视频链接（读页面公开标签，拿不到留空）
      const media = await fetchPageMedia(url).catch(() => EMPTY_MEDIA);
      const isStatus = /\/status\/\d+/.test(parsed.pathname);
      const kind = classify(url) === "report" && hostOf(url) !== "x.com" ? "manual" : classify(url);
      const title =
        args.title ||
        (handle
          ? isStatus
            ? `@${handle} 的帖子`
            : `@${handle} 的 X 账号页`
          : `${hostOf(url)} 的链接`);
      const [inserted] = await db
        .insert(schema.savedItems)
        .values({
          title,
          url,
          source: hostOf(url),
          snippet: "",
          kind,
          handle,
          imageUrl: media.imageUrl,
          videoUrl: media.videoUrl,
          videoPosterUrl: media.videoPosterUrl,
          note: args.note,
          tags: args.tags,
          insertedAt: new Date(),
          insertedBy: "user",
          insertSource: "user_manual",
          userConfirmed: true,
          confirmStatus: "confirmed",
        })
        .returning();
      if (!inserted) throw new Error("存入「已存信息」失败，请再试一次。");
      ctx.invalidateQueries();
      return { id: inserted.id, alreadySaved: false, message: "已存入「已存信息」。" };
    },
  }),

  updateItem: defineAction({
    description: "更新收藏条目的状态（待看/重要/已研究）、标签、备注或标题。",
    request: z.object({
      id: z.number().int().positive(),
      title: z.string().trim().min(1).max(500).optional(),
      status: statusSchema.optional(),
      tags: z.string().max(300).optional(),
      note: z.string().max(4000).optional(),
      imageUrl: z.string().max(2000).optional(),
      videoUrl: z.string().max(2000).optional(),
      videoPosterUrl: z.string().max(2000).optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const patch: Partial<typeof schema.savedItems.$inferInsert> = { updatedAt: new Date() };
      if (args.title !== undefined) patch.title = args.title;
      if (args.status !== undefined) patch.status = args.status;
      if (args.tags !== undefined) patch.tags = args.tags;
      if (args.note !== undefined) patch.note = args.note;
      if (args.imageUrl !== undefined) patch.imageUrl = cleanMediaUrl(args.imageUrl);
      if (args.videoUrl !== undefined) patch.videoUrl = cleanMediaUrl(args.videoUrl);
      if (args.videoPosterUrl !== undefined) patch.videoPosterUrl = cleanMediaUrl(args.videoPosterUrl);
      await db.update(schema.savedItems).set(patch).where(eq(schema.savedItems.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteItem: defineAction({
    description:
      "把「已存信息」里的一条设为删除（确认字段改为待删除）：立刻从界面隐藏，定期清理任务会真正删掉并解除研究主题挂载；清理前可在「AI推荐给我的」里恢复。用户说不要这条、不认可这条时用这个。",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.savedItems)
        .set({ confirmStatus: "to_delete", userConfirmed: false, updatedAt: new Date() })
        .where(eq(schema.savedItems.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  bulkDeleteEntries: defineAction({
    description:
      "批量不认可：把勾选的条目一次都标为不认可进垃圾桶（确认字段改为待删除）。标后立刻隐藏，每天早上自动清空真正删掉（也可点「清空垃圾桶」马上清；离线推荐清理后同一链接不会再被 Muse 推荐存入），清理前可恢复。返回处理了几条。操作前应先让用户确认要处理哪些。",
    request: z.object({
      savedIds: z.array(z.number().int().positive()).max(500).default([]),
      hitIds: z.array(z.number().int().positive()).max(500).default([]),
    }),
    response: z.object({
      deletedSaved: z.number(),
      dismissedHits: z.number(),
      message: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let deletedSaved = 0;
      let dismissedHits = 0;
      if (args.savedIds.length > 0) {
        const rows = await db
          .select({ id: schema.savedItems.id })
          .from(schema.savedItems)
          .where(inArray(schema.savedItems.id, args.savedIds));
        deletedSaved = rows.length;
        await db
          .update(schema.savedItems)
          .set({ confirmStatus: "to_delete", userConfirmed: false, updatedAt: new Date() })
          .where(inArray(schema.savedItems.id, args.savedIds));
      }
      if (args.hitIds.length > 0) {
        const rows = await db
          .select({ id: schema.interestHits.id })
          .from(schema.interestHits)
          .where(
            and(eq(schema.interestHits.status, "new"), inArray(schema.interestHits.id, args.hitIds)),
          );
        dismissedHits = rows.length;
        await db
          .update(schema.interestHits)
          .set({ confirmStatus: "to_delete" })
          .where(inArray(schema.interestHits.id, args.hitIds));
      }
      ctx.invalidateQueries();
      const total = deletedSaved + dismissedHits;
      return {
        deletedSaved,
        dismissedHits,
        message:
          total > 0
            ? `已批量不认可 ${total} 条，都进垃圾桶了，不再显示；每天早上自动清空，也可以点「清空垃圾桶」马上清${dismissedHits > 0 ? "，离线推荐清理后同一链接不会再被 Muse 推荐存入" : ""}。清理前可在「AI推荐给我的」里恢复。`
            : "没有找到要处理的条目，可能已经处理过了。",
      };
    },
  }),

  confirmItem: defineAction({
    description:
      "用户查看确认后认可一条 Muse 自动存入的信息，确认它留在「已存信息」里（去掉待确认提醒）。",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.savedItems)
        .set({ userConfirmed: true, confirmStatus: "confirmed", updatedAt: new Date() })
        .where(eq(schema.savedItems.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  confirmAllClaude: defineAction({
    description:
      "用户查看后认可 Muse 自动存入的全部待确认信息，一次确认它们都留在「已存信息」里（离线搜集箱里待确认的推荐也一并收藏留下）。",
    request: z.object({}),
    response: z.object({ confirmedSaved: z.number(), confirmedHits: z.number(), message: z.string() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const pendingSaved = await db
        .select({ id: schema.savedItems.id })
        .from(schema.savedItems)
        .where(and(eq(schema.savedItems.insertedBy, "muse"), eq(schema.savedItems.confirmStatus, "pending")));
      if (pendingSaved.length > 0) {
        await db
          .update(schema.savedItems)
          .set({ userConfirmed: true, confirmStatus: "confirmed", updatedAt: new Date() })
          .where(and(eq(schema.savedItems.insertedBy, "muse"), eq(schema.savedItems.confirmStatus, "pending")));
      }
      const hits = await db
        .select()
        .from(schema.interestHits)
        .where(and(eq(schema.interestHits.status, "new"), eq(schema.interestHits.confirmStatus, "pending")));
      let confirmedHits = 0;
      for (const hit of hits) {
        const existing = await db
          .select({ id: schema.savedItems.id })
          .from(schema.savedItems)
          .where(eq(schema.savedItems.url, hit.url))
          .limit(1);
        if (existing.length === 0) {
          const interests = await db
            .select()
            .from(schema.interests)
            .where(eq(schema.interests.id, hit.interestId))
            .limit(1);
          await db.insert(schema.savedItems).values({
            title: hit.title,
            url: hit.url,
            source: hit.source,
            snippet: hit.snippet,
            kind: hit.kind,
            handle: hit.handle,
            originQuery: interests[0] ? `兴趣点：${interests[0].title}` : "离线搜集",
            note: hit.refineReason ? `Muse 提炼后留下的：${hit.refineReason}` : "",
            publishedLabel: hit.publishedLabel,
            imageUrl: hit.imageUrl,
            videoUrl: hit.videoUrl,
            videoPosterUrl: hit.videoPosterUrl,
            fitScore: hit.fitScore,
            freshnessScore: hit.freshnessScore,
            heatScore: hit.heatScore,
            insertedAt: hit.insertedAt,
            insertedBy: "muse",
            insertSource: "muse_offline",
            userConfirmed: true,
            confirmStatus: "confirmed",
          });
        }
        await db
          .update(schema.interestHits)
          .set({ status: "saved", confirmStatus: "confirmed" })
          .where(eq(schema.interestHits.id, hit.id));
        confirmedHits += 1;
      }
      ctx.invalidateQueries();
      const total = pendingSaved.length + confirmedHits;
      return {
        confirmedSaved: pendingSaved.length,
        confirmedHits,
        message: total > 0 ? `已确认 ${total} 条AI推荐都留在已存信息里。` : "没有待确认的AI推荐。",
      };
    },
  }),

  bulkConfirmEntries: defineAction({
    description:
      "批量确认留下：把勾选的待确认条目一次都确认留在「已存信息」里（离线搜集箱里勾选的推荐会存进已存信息并标已确认）。返回处理了几条。用户在「AI推荐给我的」待确认列表勾选后说批量留下时用这个；全部留下用 confirmAllClaude。",
    request: z.object({
      savedIds: z.array(z.number().int().positive()).max(500).default([]),
      hitIds: z.array(z.number().int().positive()).max(500).default([]),
    }),
    response: z.object({ confirmedSaved: z.number(), confirmedHits: z.number(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let confirmedSaved = 0;
      if (args.savedIds.length > 0) {
        const rows = await db
          .select({ id: schema.savedItems.id })
          .from(schema.savedItems)
          .where(
            and(
              inArray(schema.savedItems.id, args.savedIds),
              eq(schema.savedItems.confirmStatus, "pending"),
            ),
          );
        confirmedSaved = rows.length;
        if (rows.length > 0) {
          await db
            .update(schema.savedItems)
            .set({ userConfirmed: true, confirmStatus: "confirmed", updatedAt: new Date() })
            .where(inArray(schema.savedItems.id, rows.map((r) => r.id)));
        }
      }
      let confirmedHits = 0;
      if (args.hitIds.length > 0) {
        const hits = await db
          .select()
          .from(schema.interestHits)
          .where(
            and(
              eq(schema.interestHits.status, "new"),
              eq(schema.interestHits.confirmStatus, "pending"),
              inArray(schema.interestHits.id, args.hitIds),
            ),
          );
        for (const hit of hits) {
          const existing = await db
            .select({ id: schema.savedItems.id })
            .from(schema.savedItems)
            .where(eq(schema.savedItems.url, hit.url))
            .limit(1);
          if (existing.length === 0) {
            const interests = await db
              .select()
              .from(schema.interests)
              .where(eq(schema.interests.id, hit.interestId))
              .limit(1);
            await db.insert(schema.savedItems).values({
              title: hit.title,
              url: hit.url,
              source: hit.source,
              snippet: hit.snippet,
              kind: hit.kind,
              handle: hit.handle,
              originQuery: interests[0] ? `兴趣点：${interests[0].title}` : "离线搜集",
              note: hit.refineReason ? `Muse 提炼后留下的：${hit.refineReason}` : "",
              publishedLabel: hit.publishedLabel,
              imageUrl: hit.imageUrl,
              videoUrl: hit.videoUrl,
              videoPosterUrl: hit.videoPosterUrl,
              fitScore: hit.fitScore,
              freshnessScore: hit.freshnessScore,
              heatScore: hit.heatScore,
              insertedAt: hit.insertedAt,
              insertedBy: "muse",
              insertSource: "muse_offline",
              userConfirmed: true,
              confirmStatus: "confirmed",
            });
          }
          await db
            .update(schema.interestHits)
            .set({ status: "saved", confirmStatus: "confirmed" })
            .where(eq(schema.interestHits.id, hit.id));
          confirmedHits += 1;
        }
      }
      ctx.invalidateQueries();
      const total = confirmedSaved + confirmedHits;
      return {
        confirmedSaved,
        confirmedHits,
        message:
          total > 0
            ? `已批量确认留下 ${total} 条，都留在已存信息里了。`
            : "勾选的这些不是待确认状态，没有需要确认留下的。",
      };
    },
  }),

  createTopic: defineAction({
    description: "新建一个研究主题，可写清想弄明白的问题。",
    request: z.object({
      title: z.string().trim().min(1, "给研究主题起个名字").max(200),
      question: z.string().max(1000).default(""),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [inserted] = await db
        .insert(schema.researchTopics)
        .values({ title: args.title, question: args.question })
        .returning();
      if (!inserted) throw new Error("新建研究主题失败，请再试一次。");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  updateTopic: defineAction({
    description: "更新研究主题的标题、问题或简报正文。",
    request: z.object({
      id: z.number().int().positive(),
      title: z.string().trim().min(1).max(200).optional(),
      question: z.string().max(1000).optional(),
      brief: z.string().max(30000).optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const patch: Partial<typeof schema.researchTopics.$inferInsert> = { updatedAt: new Date() };
      if (args.title !== undefined) patch.title = args.title;
      if (args.question !== undefined) patch.question = args.question;
      if (args.brief !== undefined) patch.brief = args.brief;
      await db.update(schema.researchTopics).set(patch).where(eq(schema.researchTopics.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteTopic: defineAction({
    description: "删除一个研究主题（收藏条目本身保留）。",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.delete(schema.researchItems).where(eq(schema.researchItems.topicId, args.id)),
        db.delete(schema.researchTopics).where(eq(schema.researchTopics.id, args.id)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  attachItem: defineAction({
    description: "把一条收藏挂到某个研究主题下。",
    request: z.object({
      topicId: z.number().int().positive(),
      itemId: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const existing = await db
        .select()
        .from(schema.researchItems)
        .where(and(eq(schema.researchItems.topicId, args.topicId), eq(schema.researchItems.itemId, args.itemId)))
        .limit(1);
      if (existing.length === 0) {
        await db.insert(schema.researchItems).values({ topicId: args.topicId, itemId: args.itemId });
      }
      await db
        .update(schema.researchTopics)
        .set({ updatedAt: new Date() })
        .where(eq(schema.researchTopics.id, args.topicId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  detachItem: defineAction({
    description: "把一条收藏从研究主题下移除（收藏本身保留）。",
    request: z.object({
      topicId: z.number().int().positive(),
      itemId: z.number().int().positive(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.researchItems)
        .where(and(eq(schema.researchItems.topicId, args.topicId), eq(schema.researchItems.itemId, args.itemId)));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  generateBrief: defineAction({
    description: "根据研究主题下已挂载的收藏条目生成中文研究简报（只依据已存标题与摘要，带出处），并保存到该主题。",
    request: z.object({ topicId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), brief: z.string(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const topics = await db
        .select()
        .from(schema.researchTopics)
        .where(eq(schema.researchTopics.id, args.topicId))
        .limit(1);
      const topic = topics[0];
      if (!topic) return { ok: false, brief: "", message: "找不到这个研究主题。" };
      const links = await db
        .select()
        .from(schema.researchItems)
        .where(eq(schema.researchItems.topicId, args.topicId))
        .orderBy(asc(schema.researchItems.id));
      if (links.length === 0) {
        return { ok: false, brief: "", message: "先把几条收藏挂到这个主题下，再生成简报。" };
      }
      const items = await db
        .select()
        .from(schema.savedItems)
        .where(inArray(schema.savedItems.id, links.map((l) => l.itemId)));
      const ordered = links
        .map((l) => items.find((i) => i.id === l.itemId))
        .filter((i): i is typeof schema.savedItems.$inferSelect => i !== undefined && i.confirmStatus !== "to_delete");

      const sourceLines = ordered
        .map((item, idx) => {
          const who = item.handle ? `@${item.handle}` : item.source;
          return `[${idx + 1}] ${item.title}（${who}）\n摘要：${item.snippet || "（无摘要）"}${item.note ? `\n我的备注：${item.note}` : ""}\n链接：${item.url}`;
        })
        .join("\n\n");

      let brief = "";
      let message = "简报已生成并保存。";
      try {
        const out = await ctx.inference.complete(
          `研究主题：${topic.title}\n想弄明白的问题：${topic.question || "（未填写）"}\n\n下面是从 X 公开信息搜集到的条目（标题、摘要、链接）。请只依据这些条目写中文研究简报，不要补充条目之外的事实；信息不足或互相矛盾时明确指出。每个要点后面标注出处编号，如 [1]。\n\n${sourceLines}`,
          {
            schema: z.object({
              overview: z.string().describe("一段话概览：这件事目前能确认什么"),
              points: z.array(z.string()).describe("关键要点，每条带出处编号"),
              disagreements: z.array(z.string()).describe("不同说法或不确定之处，没有则空数组"),
              gaps: z.array(z.string()).describe("还缺什么信息、下一步该查什么"),
            }),
            timeout_secs: 120,
          },
        );
        const sections = [`## 概览\n${out.overview}`];
        if (out.points.length) sections.push(`## 关键要点\n${out.points.map((p) => `- ${p}`).join("\n")}`);
        if (out.disagreements.length)
          sections.push(`## 不同说法与不确定\n${out.disagreements.map((p) => `- ${p}`).join("\n")}`);
        if (out.gaps.length) sections.push(`## 还缺什么\n${out.gaps.map((p) => `- ${p}`).join("\n")}`);
        sections.push(
          `## 出处\n${ordered.map((item, idx) => `[${idx + 1}] ${item.title} — ${item.url}`).join("\n")}`,
        );
        brief = sections.join("\n\n");
      } catch {
        // Extractive fallback: never invent, just assemble what is saved.
        brief = [
          `## 已搜集条目摘录`,
          ...ordered.map(
            (item, idx) =>
              `### [${idx + 1}] ${item.title}\n${item.snippet || "（无摘要）"}${item.note ? `\n备注：${item.note}` : ""}\n${item.url}`,
          ),
        ].join("\n\n");
        message = "智能整理这次没成功，已先把条目摘录拼成简报保存。";
      }

      await db
        .update(schema.researchTopics)
        .set({ brief, updatedAt: new Date() })
        .where(eq(schema.researchTopics.id, args.topicId));
      ctx.invalidateQueries();
      return { ok: true, brief, message };
    },
  }),

  analyzeResults: defineAction({
    description: "对一批刚搜到的 X 公开信息做进一步分析：概览、关键信号、不同说法与下一步该查什么，只依据传入条目并标注出处编号。",
    request: z.object({
      query: z.string().trim().min(1).max(200),
      results: z
        .array(
          z.object({
            title: z.string().max(500),
            url: z.string().max(2000),
            source: z.string().max(200).default(""),
            snippet: z.string().max(4000).default(""),
            kind: kindSchema.default("report"),
            handle: z.string().max(50).nullable().default(null),
          }),
        )
        .min(1)
        .max(20),
    }),
    response: z.object({ ok: z.boolean(), analysis: z.string(), message: z.string() }),
    async handler(ctx, args) {
      const sourceLines = args.results
        .map((item, idx) => {
          const who = item.handle ? `@${item.handle}` : item.source;
          return `[${idx + 1}] ${item.title}（${who}）\n摘要：${item.snippet || "（无摘要）"}\n链接：${item.url}`;
        })
        .join("\n\n");
      try {
        const out = await ctx.inference.complete(
          `用户在 Xpert 里搜索了「${args.query}」，下面是搜到的 X 公开信息条目（X原帖、帖子聚合、相关报道混合）。请只依据这些条目做中文分析，不要补充条目之外的事实；区分哪些是原帖说法、哪些是报道转述；信息不足或互相矛盾时明确指出。每个要点后面标注出处编号，如 [1]。\n\n${sourceLines}`,
          {
            schema: z.object({
              overview: z.string().describe("一段话概览：围绕这个搜索，X 上目前能确认在发生什么"),
              signals: z.array(z.string()).describe("关键信号/要点，每条带出处编号"),
              voices: z.array(z.string()).describe("主要发声账号或来源及其立场，没有则空数组"),
              disagreements: z.array(z.string()).describe("不同说法或不确定之处，没有则空数组"),
              nextSteps: z.array(z.string()).describe("下一步建议查什么、关注谁"),
            }),
            timeout_secs: 120,
          },
        );
        const sections = [`## 概览\n${out.overview}`];
        if (out.signals.length) sections.push(`## 关键信号\n${out.signals.map((p) => `- ${p}`).join("\n")}`);
        if (out.voices.length) sections.push(`## 谁在发声\n${out.voices.map((p) => `- ${p}`).join("\n")}`);
        if (out.disagreements.length)
          sections.push(`## 不同说法与不确定\n${out.disagreements.map((p) => `- ${p}`).join("\n")}`);
        if (out.nextSteps.length) sections.push(`## 下一步\n${out.nextSteps.map((p) => `- ${p}`).join("\n")}`);
        sections.push(
          `## 出处\n${args.results.map((item, idx) => `[${idx + 1}] ${item.title} — ${item.url}`).join("\n")}`,
        );
        return { ok: true, analysis: sections.join("\n\n"), message: "分析完成，可存为研究主题继续跟进。" };
      } catch {
        const analysis = [
          `## 本批结果摘录（共 ${args.results.length} 条）`,
          ...args.results.map(
            (item, idx) => `### [${idx + 1}] ${item.title}\n${item.snippet || "（无摘要）"}\n${item.url}`,
          ),
        ].join("\n\n");
        return { ok: true, analysis, message: "智能分析这次没成功，已先把本批结果摘录整理出来。" };
      }
    },
  }),

  translateResult: defineAction({
    description: "把一条搜到的 X 公开信息（标题和摘要）翻译成指定语言（20 种可选，含中英日韩法德西葡俄阿等），默认中文；外文信息旁点「翻译」时调用，译文显示在原文下面，只翻译不改写。",
    request: z.object({
      title: z.string().trim().min(1).max(500),
      snippet: z.string().max(4000).default(""),
      targetLanguage: z
        .enum(["zh", "zh-TW", "en", "ja", "ko", "fr", "de", "es", "pt", "it", "ru", "uk", "ar", "hi", "th", "vi", "id", "tr", "nl", "pl"])
        .default("zh"),
    }),
    response: z.object({
      ok: z.boolean(),
      title: z.string(),
      snippet: z.string(),
      languageLabel: z.string(),
      message: z.string(),
    }),
    async handler(ctx, args) {
      const labels: Record<string, string> = {
        zh: "简体中文",
        "zh-TW": "繁體中文",
        en: "English",
        ja: "日本語",
        ko: "한국어",
        fr: "Français",
        de: "Deutsch",
        es: "Español",
        pt: "Português",
        it: "Italiano",
        ru: "Русский",
        uk: "Українська",
        ar: "العربية",
        hi: "हिन्दी",
        th: "ไทย",
        vi: "Tiếng Việt",
        id: "Bahasa Indonesia",
        tr: "Türkçe",
        nl: "Nederlands",
        pl: "Polski",
      };
      const languageLabel = labels[args.targetLanguage] ?? "中文";
      // 原文已经是目标语言就直接返回，不等模型（中文结果点翻译曾白等好几秒）
      const sample = `${args.title} ${args.snippet}`;
      const count = (re: RegExp) => (sample.match(re) ?? []).length;
      const cjk = count(/[一-鿿]/g);
      const kana = count(/[぀-ヿ]/g);
      const hangul = count(/[가-힣]/g);
      const latin = count(/[A-Za-z]/g);
      const alreadyTarget =
        (args.targetLanguage === "zh" && cjk >= 8 && cjk > latin) ||
        (args.targetLanguage === "ja" && kana >= 5) ||
        (args.targetLanguage === "ko" && hangul >= 5) ||
        (args.targetLanguage === "en" && latin >= 20 && cjk + kana + hangul === 0);
      if (alreadyTarget) {
        return {
          ok: true,
          title: args.title,
          snippet: args.snippet,
          languageLabel,
          message: `原文已经是${languageLabel}，不用翻译。`,
        };
      }
      // 摘要截短再译：搜索摘要本来就短，超长的截到 1200 字明显更快
      const attempt = (snippetLimit: number, timeoutSecs: number) =>
        ctx.inference.complete(
          `把下面标题和摘要忠实翻译成${languageLabel}，不增删、不解释；@账号、专有名词、数字、链接保持原样；摘要为空时译文摘要也为空。\n\n标题：${args.title}\n摘要：${args.snippet.slice(0, snippetLimit) || "（无）"}`,
          {
            schema: z.object({
              title: z.string().describe(`标题的${languageLabel}译文`),
              snippet: z.string().describe(`摘要的${languageLabel}译文，原文无摘要时为空字符串`),
            }),
            timeout_secs: timeoutSecs,
          },
        );
      try {
        let out: { title: string; snippet: string };
        try {
          out = await attempt(1200, 45);
        } catch {
          // 第一次失败自动用更短的摘要重试一次，不让用户干等后还要自己再点
          out = await attempt(500, 45);
        }
        if (!out.title.trim()) throw new Error("empty translation");
        return {
          ok: true,
          title: out.title,
          snippet: out.snippet,
          languageLabel,
          message: `已翻译成${languageLabel}。`,
        };
      } catch {
        return {
          ok: false,
          title: "",
          snippet: "",
          languageLabel,
          message: "翻译这次没成功（已自动重试一次），点这条下面的「重新翻译」再试。",
        };
      }
    },
  }),

  chatWithMuse: defineAction({
    description: "Xpert 里聊天小气泡的对话：用户打字跟 Muse 聊，可结合当前搜索结果上下文讨论；只聊天，不直接操作搜集保存。",
    request: z.object({
      messages: z
        .array(
          z.object({
            role: z.enum(["user", "assistant"]),
            content: z.string().trim().min(1).max(2000),
          }),
        )
        .min(1)
        .max(30),
      context: z.string().max(8000).default(""),
    }),
    response: z.object({ ok: z.boolean(), reply: z.string(), message: z.string() }),
    async handler(ctx, args) {
      const transcript = args.messages
        .map((m) => `${m.role === "user" ? "用户" : "Muse"}：${m.content}`)
        .join("\n\n");
      try {
        const out = await ctx.inference.complete(
          `你是 Muse，正在 Xpert（一个搜索、管理 X 公开信息的工具）里通过聊天小窗口陪用户打字聊天——用户没法语音聊天，所以在这里打字。你可以帮用户理解、讨论搜到的信息，解释英文内容，商量下一步搜什么、关注谁。用用户说话的语言回复，默认中文，简洁温暖。涉及当前搜索结果时只依据下面给的上下文，不编造帖子内容，不确定就明说。你不能直接替用户搜索、保存或修改工具里的数据；用户想做这些时，告诉他点页面上对应的按钮（搜索框、「筛选缩小范围」、勾选后导入、「录为兴趣点」等）。\n\n当前上下文：\n${args.context || "（还没有搜索结果）"}\n\n对话记录：\n${transcript}\n\n请回复用户最后一句话。`,
          {
            schema: z.object({ reply: z.string().describe("给用户的回复") }),
            timeout_secs: 90,
          },
        );
        return { ok: true, reply: out.reply, message: "" };
      } catch {
        return { ok: false, reply: "", message: "这条没发成功，请再发一次。" };
      }
    },
  }),

  saveAnalysisAsTopic: defineAction({
    description:
      "把一次搜索的分析连同这批结果一起存为研究主题：结果自动存入「已存信息」并挂到主题下，分析成为主题简报。新存入的条目会记录插入时间和来源：insertSource 默认 user_search（用户手动搜索后存入）；Muse 离线搜集的传 muse_offline、Muse 提炼的传 muse_refine、Muse 聊天里存的传 muse_chat。",
    request: z.object({
      title: z.string().trim().min(1).max(200),
      brief: z.string().max(30000).default(""),
      originQuery: z.string().max(200).default(""),
      insertSource: insertSourceSchema.default("user_search"),
      items: z
        .array(
          z.object({
            title: z.string().trim().min(1).max(500),
            url: z.string().trim().min(1).max(2000),
            source: z.string().max(200).default(""),
            snippet: z.string().max(4000).default(""),
            kind: kindSchema.default("report"),
            handle: z.string().max(50).nullable().default(null),
            publishedLabel: z.string().max(100).default(""),
            ...mediaRequestFields,
          }),
        )
        .max(20)
        .default([]),
    }),
    response: z.object({ topicId: z.number(), savedCount: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [topic] = await db
        .insert(schema.researchTopics)
        .values({ title: args.title, question: args.originQuery ? `围绕搜索「${args.originQuery}」` : "", brief: args.brief })
        .returning();
      if (!topic) throw new Error("存为研究主题失败，请再试一次。");
      let savedCount = 0;
      for (const item of args.items) {
        const existing = await db
          .select()
          .from(schema.savedItems)
          .where(eq(schema.savedItems.url, item.url))
          .limit(1);
        let itemId = existing[0]?.id;
        if (!itemId) {
          const [inserted] = await db
            .insert(schema.savedItems)
            .values({
              title: item.title,
              url: item.url,
              source: item.source || hostOf(item.url),
              snippet: item.snippet,
              kind: item.kind,
              handle: item.handle,
              originQuery: args.originQuery,
              publishedLabel: item.publishedLabel,
              ...mediaInsertValues(item),
              insertedAt: new Date(),
              insertedBy: insertedByOf(args.insertSource),
              insertSource: args.insertSource,
              userConfirmed: insertedByOf(args.insertSource) !== "muse",
          confirmStatus: confirmStatusOf(args.insertSource),
            })
            .returning();
          itemId = inserted?.id;
          if (itemId) savedCount += 1;
        }
        if (itemId) {
          await db.insert(schema.researchItems).values({ topicId: topic.id, itemId });
        }
      }
      ctx.invalidateQueries();
      return { topicId: topic.id, savedCount };
    },
  }),

  addWatch: defineAction({
    description: "添加关注账号：把一个 X 账号（@名字）写入「研究方向」的关注账号列表，之后可一键重搜最新动态；关注账号后面有「新帖自动入库」开关，默认打开（用户离线时后台搜到该账号新原帖就自动存进已存信息），可用 setWatchAutoSave 关掉；返回写入后的关注账号总数，方便界面确认真的加进去了。这里只关注账号，不关注话题——已关注的话题就是已录入的兴趣点，话题请用 addInterest 录为兴趣点，不要用这个动作加话题。",
    request: z.object({
      kind: z.enum(["account", "keyword"]),
      value: z.string().trim().min(1, "先输入账号").max(200),
    }),
    response: z.object({
      id: z.number(),
      alreadyExists: z.boolean(),
      value: z.string(),
      watchlistCount: z.number(),
      addedCount: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // 已关注的话题就是已录入的兴趣点，重复了，不再单独关注话题。
      if (args.kind === "keyword") {
        throw new Error("已关注的话题就是已录入的兴趣点，不再单独关注话题；请把这个话题录为兴趣点。");
      }
      let value = args.value.trim();
      const handle = value.replace(/^@+/, "").trim();
      if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) {
        throw new Error(`账号名「${args.value}」不完整，没能添加到关注账号，请换一个账号再试。`);
      }
      value = `@${handle}`;
      const values = [value];
      const existing = (await db.select().from(schema.watchlist)).filter(
        (w) => w.kind === "account",
      );
      const existingKeys = new Set(existing.map((w) => w.value.toLowerCase()));
      const fresh = values.filter((v) => !existingKeys.has(v.toLowerCase()));
      if (fresh.length === 0) {
        const found = existing.find(
          (w) => w.value.toLowerCase() === (values[0] ?? "").toLowerCase(),
        );
        return {
          id: found?.id ?? 0,
          alreadyExists: true,
          value: values.join("、"),
          watchlistCount: existing.length,
          addedCount: 0,
        };
      }
      const insertedRows = await db
        .insert(schema.watchlist)
        .values(fresh.map((v) => ({ kind: args.kind, value: v })))
        .returning();
      const first = insertedRows[0];
      if (!first) throw new Error(`把 ${value} 添加到关注列表失败，没有加进去，请再试一次。`);
      ctx.invalidateQueries();
      return {
        id: first.id,
        alreadyExists: false,
        value: fresh.join("、"),
        watchlistCount: existing.length + fresh.length,
        addedCount: fresh.length,
      };
    },
  }),

  deleteWatch: defineAction({
    description: "取消关注一个账号。",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.watchlist).where(eq(schema.watchlist.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  setWatchAutoSave: defineAction({
    description:
      "打开或关闭一个关注账号后面的「新帖自动入库」开关（默认打开）：开着时，用户离线后台也会轮流检查这个账号，搜到没存过的新原帖就自动存进「已存信息」；关掉后只在用户手动点「搜最新动态」时看，不再自动存。用户在聊天里说某个账号不要自动存新帖、或恢复自动存时用这个。",
    request: z.object({
      id: z.number().int().positive(),
      enabled: z.boolean(),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.watchlist).where(eq(schema.watchlist.id, args.id)).limit(1);
      const watch = rows[0];
      if (!watch) return { ok: false, message: "这个关注已经不在列表里了。" };
      if (watch.kind !== "account") return { ok: false, message: "只有关注账号有「新帖自动入库」开关。" };
      await db
        .update(schema.watchlist)
        .set({ autoSaveNewPosts: args.enabled })
        .where(eq(schema.watchlist.id, args.id));
      ctx.invalidateQueries();
      return {
        ok: true,
        message: args.enabled
          ? `已打开 ${watch.value} 的「新帖自动入库」：你离线时后台也会检查它，搜到新原帖就自动存进「已存信息」。`
          : `已关掉 ${watch.value} 的「新帖自动入库」：之后只在你手动点「搜最新动态」时看，不再自动存。`,
      };
    },
  }),

  collectWatchAccounts: defineAction({
    description:
      "检查关注账号的新帖并自动入库：轮流检查「新帖自动入库」开关开着的关注账号（默认打开），用公开搜索找该账号的 X 原帖，把没存过的新帖自动存进「已存信息」（来源标为 Muse 关注账号新帖自动存入、已确认，不用再逐条确认；每账号每轮最多 5 条，已存过或删过的不重复存）。由后台定时任务约每 4 小时在用户离线时调用，也可手动触发立即检查。开关关掉的账号不会被检查。",
    request: z.object({
      limit: z.number().int().min(1).max(5).default(3),
      watchId: z.number().int().positive().optional(),
    }),
    response: z.object({
      checkedAccounts: z.array(z.string()),
      newCount: z.number(),
      message: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const accounts = (await db.select().from(schema.watchlist)).filter((w) => w.kind === "account");
      const enabled = accounts.filter((w) => w.autoSaveNewPosts);
      const due = args.watchId
        ? enabled.filter((w) => w.id === args.watchId)
        : [...enabled]
            .sort((a, b) => (a.lastAutoCheckedAt?.getTime() ?? 0) - (b.lastAutoCheckedAt?.getTime() ?? 0))
            .slice(0, args.limit);
      if (due.length === 0) {
        return {
          checkedAccounts: [],
          newCount: 0,
          message:
            accounts.length === 0
              ? "还没有关注账号。先在「研究方向」添加关注账号，开关默认打开，之后新帖会自动存进「已存信息」。"
              : args.watchId
                ? "这个账号的「新帖自动入库」开关关着，不会自动检查；打开开关后才会自动存新帖。"
                : "关注账号的「新帖自动入库」开关都关着，不会自动存新帖；打开某个账号后面的开关就会开始。",
        };
      }
      const [savedRows, hitRows, seenRows] = await Promise.all([
        db.select({ url: schema.savedItems.url }).from(schema.savedItems),
        db.select({ url: schema.interestHits.url }).from(schema.interestHits),
        db.select({ urlKey: schema.autoSavedSeen.urlKey }).from(schema.autoSavedSeen),
      ]);
      const known = new Set([...savedRows, ...hitRows].map((r) => urlKey(r.url)));
      const seen = new Set(seenRows.map((r) => r.urlKey));
      const markSeen = async (key: string, handle: string) => {
        if (seen.has(key)) return;
        seen.add(key);
        await db.insert(schema.autoSavedSeen).values({ urlKey: key, handle }).onConflictDoNothing();
      };
      let totalNew = 0;
      let failed = 0;
      const checkedAccounts: string[] = [];
      const perAccount: string[] = [];
      for (const watch of due) {
        const handle = watch.value.replace(/^@+/, "");
        let results: SearchResult[];
        try {
          results = await runSearch(ctx, `@${handle}`, "account");
        } catch {
          failed += 1;
          continue;
        }
        checkedAccounts.push(watch.value);
        // 只认这个账号自己的 X 原帖链接（x.com/<账号>/status/…）。
        // 公开搜索很少直接返回原帖链接，更多是聚合页和报道在正文里
        // 引用原帖链接，所以结果链接和标题/摘要里出现的原帖链接都提取；
        // 聚合页、报道本身和别人提他的帖子不自动存，避免存错。
        // 帖子 ID 至少 15 位，摘要里被截断的半截 ID 不算。
        const ownPostById = new Map<
          string,
          {
            url: string;
            title: string;
            snippet: string;
            source: string;
            publishedLabel: string;
            imageUrl: string;
            videoUrl: string;
            videoPosterUrl: string;
            heatScore: number;
          }
        >();
        const statusRe = new RegExp(
          `(?:x\\.com|twitter\\.com)/${handle}/status/(\\d{15,})`,
          "gi",
        );
        for (const r of results) {
          for (const match of `${r.url} ${r.title} ${r.snippet}`.matchAll(statusRe)) {
            const statusId = match[1];
            if (!statusId || ownPostById.has(statusId)) continue;
            ownPostById.set(statusId, {
              url: `https://x.com/${handle}/status/${statusId}`,
              // 从报道/聚合页里提取的，标题标明是该账号的帖子、出处在摘要里
              title: r.kind === "x_post" ? r.title : `@${handle} 的帖子 · ${r.title}`,
              snippet: r.snippet,
              source: "x.com",
              publishedLabel: r.publishedLabel,
              imageUrl: r.imageUrl,
              videoUrl: r.videoUrl,
              videoPosterUrl: r.videoPosterUrl,
              heatScore: r.heatScore,
            });
          }
        }
        const ownPosts = [...ownPostById.values()];
        const firstCheck = watch.lastAutoCheckedAt === null;
        let savedHere = 0;
        for (const r of ownPosts) {
          const key = urlKey(r.url);
          if (seen.has(key)) continue;
          if (known.has(key)) {
            // 已经在库里（比如用户自己存过）：记下，删掉后也不再自动塞回来
            await markSeen(key, handle);
            continue;
          }
          // 首次检查只先存最靠前的几条，其余记为见过——不然会把这个
          // 账号的旧帖一轮轮灌进库；之后只存新出现的帖子。
          const cap = firstCheck ? 3 : 5;
          if (savedHere >= cap) {
            if (firstCheck) await markSeen(key, handle);
            continue;
          }
          known.add(key);
          await db.insert(schema.savedItems).values({
            title: r.title.slice(0, 500),
            url: r.url,
            source: r.source,
            snippet: r.snippet.slice(0, 4000),
            kind: "x_post",
            handle,
            tags: "关注账号新帖",
            status: "todo",
            note: `关注账号 @${handle} 的新帖，「新帖自动入库」开关开着时 Muse 自动存入；不想自动存，可在「研究方向」关掉这个账号后面的开关。`,
            originQuery: `关注账号 @${handle}`,
            publishedLabel: r.publishedLabel,
            imageUrl: r.imageUrl,
            videoUrl: r.videoUrl,
            videoPosterUrl: r.videoPosterUrl,
            heatScore: r.heatScore,
            insertedAt: new Date(),
            insertedBy: "muse",
            insertSource: "muse_watch",
            userConfirmed: true,
            confirmStatus: "confirmed",
          });
          await markSeen(key, handle);
          savedHere += 1;
        }
        totalNew += savedHere;
        perAccount.push(
          savedHere > 0
            ? `${watch.value} 新存 ${savedHere} 条${firstCheck ? "（首次检查先存最近几条，旧帖已记下不再灌入）" : ""}`
            : `${watch.value} 没有没存过的新帖`,
        );
        await db
          .update(schema.watchlist)
          .set({
            lastAutoCheckedAt: new Date(),
            autoSavedCount: watch.autoSavedCount + savedHere,
          })
          .where(eq(schema.watchlist.id, watch.id));
      }
      ctx.invalidateQueries();
      return {
        checkedAccounts,
        newCount: totalNew,
        message:
          checkedAccounts.length === 0
            ? "这一轮检查没成功，搜索服务没返回结果，下一轮会再试；开关开着的账号不会漏掉太久。"
            : `检查了 ${checkedAccounts.length} 个开着「新帖自动入库」的关注账号：${perAccount.join("；")}。${totalNew > 0 ? "新帖已自动存进「已存信息」，来源标为「Muse 关注账号新帖自动存入」。" : ""}${failed > 0 ? `另有 ${failed} 个账号这轮没查成，下一轮再试。` : ""}`,
      };
    },
  }),

  deleteHistory: defineAction({
    description: "删除一条搜索历史记录。",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.searchHistory).where(eq(schema.searchHistory.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  clearHistory: defineAction({
    description: "清空全部搜索历史。",
    request: z.object({}),
    response: okResponse,
    async handler(ctx): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.searchHistory);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  addInterest: defineAction({
    description:
      "录入一个兴趣点（名称、搜索词、想了解什么、搜索方式），并设定离线提炼搜集参数：refineLimit 提炼条数上限（默认 50，用户设定多少每轮最多留多少，候选少于上限全放进离线搜集箱，超过则提炼删掉质量不高的只留上限条数）；collectIntervalHours 搜集周期小时数（默认 4，即每 4 小时搜一轮，用户可设成 1–72 小时的其他周期，后台每小时检查、到了该兴趣点自己的周期才搜）；timeRange 发帖时间范围（默认 last_1d 最近一天，可选 last_1h 最近一小时/last_6h/last_3d/last_7d/last_30d，since=从 timeStart 起始时间到现在，all=不限）；accountScope 账号范围（界面上是「只从已关注账号获取」开关：all=开关关、全部信息，followed_all=开关开、已关注账号全部选中（界面默认全选），followed_some=开关开、只从 accountHandles 里选中的部分已关注账号获取）；还可再按兴趣点限定（scopeInterestTitles 选中的已添加兴趣点，每一个都是可选项，可多选，不选不限；话题就是兴趣点，没有单独的关注话题）。界面上录入兴趣点是单独模块，一次录入一个，点「录入兴趣点」按钮录入，可以接着再录下一个；主界面不列兴趣点列表，「录入兴趣点」按钮右边的「兴趣点管理」按钮弹出管理页面，列出已录入的兴趣点（名字、搜索词、想了解什么，点任意一项可编辑，每条最后有删除按钮，单个删除无多选）；录好后在单独的离线提炼搜集模块设定参数、点「开始离线搜集」（参数用到已录入、启用中的兴趣点上），Muse 会在后台按参数轮流大范围搜并提炼，结果进离线搜集箱待确认。",
    request: z.object({
      title: z.string().trim().min(1, "给兴趣点起个名字").max(200),
      keywords: z.string().trim().max(200).default(""),
      note: z.string().max(1000).default(""),
      mode: interestModeSchema.default("all"),
      refineLimit: z.number().int().min(1).max(200).default(50),
      collectIntervalHours: z.number().int().min(1).max(72).default(4),
      timeRange: interestTimeRangeSchema.default("last_1d"),
      timeStart: z.string().max(64).nullable().default(null),
      accountScope: interestAccountScopeSchema.default("all"),
      accountHandles: z.array(z.string().max(32)).max(200).default([]),
      scopeInterestTitles: z.array(z.string().max(200)).max(50).default([]),
    }),
    response: z.object({ id: z.number(), alreadyExists: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const keywords = args.keywords || args.title;
      const params = validateCollectParams(args);
      const existing = await db.select().from(schema.interests);
      const found = existing.find(
        (i) => i.title.toLowerCase() === args.title.toLowerCase() && i.keywords.toLowerCase() === keywords.toLowerCase(),
      );
      if (found) return { id: found.id, alreadyExists: true };
      const [inserted] = await db
        .insert(schema.interests)
        .values({
          title: args.title,
          keywords,
          note: args.note,
          mode: args.mode,
          refineLimit: params.refineLimit,
          collectIntervalHours: params.collectIntervalHours,
          timeRange: params.timeRange,
          timeStart: params.timeStart,
          accountScope: params.accountScope,
          accountHandles: JSON.stringify(params.accountHandles),
          scopeInterestTitles: JSON.stringify(params.scopeInterestTitles),
          scopeKeywords: "[]",
        })
        .returning();
      if (!inserted) throw new Error("录入兴趣点失败，请再试一次。");
      ctx.invalidateQueries();
      return { id: inserted.id, alreadyExists: false };
    },
  }),

  updateInterest: defineAction({
    description:
      "修改兴趣点的名称、搜索词、说明、搜索方式、离线提炼搜集参数（refineLimit 提炼条数上限默认 50；collectIntervalHours 搜集周期小时数默认 4、每 4 小时搜一轮，可设 1–72 小时；timeRange 发帖时间范围默认最近一天，since 需带 timeStart 起始时间；accountScope 账号范围（界面上是「只从已关注账号获取」开关）all 开关关全部信息/followed_all 开关开已关注账号全部选择/followed_some 开关开只从 accountHandles 选中的部分已关注账号；scopeInterestTitles 再按选中的兴趣点限定，可多选；collectSelected 是否被离线提炼搜集「再按兴趣点限定」那一行的「选择兴趣点」选中（选中的就是用来搜集信息的兴趣点），默认 true，离线搜集默认就是把当前兴趣点列表全部选上的模式，用户可只选一部分或一键全选，没选中的手动和后台都不搜），或暂停/恢复它的后台搜集。用户在聊天里说某个兴趣点每轮留多少条、搜集周期改成几小时、只看最近多久发的、只从哪些关注账号获取时用这个。",
    request: z.object({
      id: z.number().int().positive(),
      title: z.string().trim().min(1).max(200).optional(),
      keywords: z.string().trim().min(1).max(200).optional(),
      note: z.string().max(1000).optional(),
      mode: interestModeSchema.optional(),
      refineLimit: z.number().int().min(1).max(200).optional(),
      collectIntervalHours: z.number().int().min(1).max(72).optional(),
      timeRange: interestTimeRangeSchema.optional(),
      timeStart: z.string().max(64).nullable().optional(),
      accountScope: interestAccountScopeSchema.optional(),
      accountHandles: z.array(z.string().max(32)).max(200).optional(),
      scopeInterestTitles: z.array(z.string().max(200)).max(50).optional(),
      enabled: z.boolean().optional(),
      collectSelected: z.boolean().optional(),
    }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.interests).where(eq(schema.interests.id, args.id)).limit(1);
      const current = rows[0];
      if (!current) throw new Error("这个兴趣点已经不在了，请刷新后再试。");
      // 参数按改完后的完整组合校验（如只改 timeRange=since 时要有起始时间）
      const params = validateCollectParams({
        refineLimit: args.refineLimit ?? current.refineLimit,
        collectIntervalHours: args.collectIntervalHours ?? current.collectIntervalHours,
        timeRange: args.timeRange ?? current.timeRange,
        timeStart: args.timeStart !== undefined ? args.timeStart : current.timeStart,
        accountScope: args.accountScope ?? current.accountScope,
        accountHandles: args.accountHandles ?? parseAccountHandles(current.accountHandles),
        scopeInterestTitles: args.scopeInterestTitles ?? parseAccountHandles(current.scopeInterestTitles),
      });
      const patch: Partial<typeof schema.interests.$inferInsert> = {
        updatedAt: new Date(),
        refineLimit: params.refineLimit,
        collectIntervalHours: params.collectIntervalHours,
        timeRange: params.timeRange,
        timeStart: params.timeStart,
        accountScope: params.accountScope,
        accountHandles: JSON.stringify(params.accountHandles),
        scopeInterestTitles: JSON.stringify(params.scopeInterestTitles),
        scopeKeywords: "[]",
      };
      if (args.title !== undefined) patch.title = args.title;
      if (args.keywords !== undefined) patch.keywords = args.keywords;
      if (args.note !== undefined) patch.note = args.note;
      if (args.mode !== undefined) patch.mode = args.mode;
      if (args.enabled !== undefined) patch.enabled = args.enabled;
      if (args.collectSelected !== undefined) patch.collectSelected = args.collectSelected;
      await db.update(schema.interests).set(patch).where(eq(schema.interests.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteInterest: defineAction({
    description: "删除一个兴趣点，并清掉它在离线搜集箱里还没处理的结果（已存的保留在「已存信息」里）。",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.batch([
        db.delete(schema.interestHits).where(eq(schema.interestHits.interestId, args.id)),
        db.delete(schema.interests).where(eq(schema.interests.id, args.id)),
      ]);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  collectInterests: defineAction({
    description:
      "按兴趣点离线搜集一轮：默认就是、也只会从用户已经录入的兴趣点来收集信息，只搜启用中、且被选中的兴趣点（离线搜集默认就是把当前兴趣点列表里所有的兴趣点都选上的模式，用户可在离线提炼搜集「再按兴趣点限定」那一行点「选择兴趣点」只选一部分或一键全选，选完点「确定」收起列表，没选中的手动和后台都不搜；没录入兴趣点时不搜集，暂停的不搜，不会自己另想话题）；每个兴趣点按自己设定的参数搜——搜集周期 collectIntervalHours（默认 4 小时一轮，用户可设 1–72 小时；respectInterval=true 的后台定时调用只搜已到自己周期的兴趣点，手动触发不传则立即搜、不受周期限制）、提炼条数上限 refineLimit（默认 50，设定多少每轮最多留多少，过滤后候选少于上限全放进离线搜集箱，超过则提炼打分删掉质量不高的只留上限条数，不会把几千条全插进数据库；待确认满额不停更——新条目综合分比该兴趣点待确认里最低分的还高，就换掉最低分那条（被换掉的按待删除处理、同一链接不再重复推荐），留下的始终是目前分数最高的那批，不高于最低分的就不进来）、发帖时间范围 timeRange（默认最近一天，可选最近一小时等或从起始时间到现在，看不出发帖时间的在限定范围内不收）、账号范围 accountScope（「只从已关注账号获取」开关关时全部信息，开时只从全部选择或部分选择的已关注账号自己发布的内容获取），还可再按选中的兴趣点限定（scopeInterestTitles，可多选）。提炼综合分 100 = 契合 40 + 新鲜有用 20 + 感受到的热度 40（热度是在公开搜索里反复出现、被多处转载的间接热度，不是 X 官方浏览/转发数，感受不到热度只按契合和新鲜有用算）；提炼结果带理由、综合分和分项、图片/视频链接先存进数据库，确认字段为待确认，等用户上线或定点通知后确认留下还是设为删除。由后台定时任务在用户离线时调用，也可手动触发。",
    request: z.object({
      limit: z.number().int().min(1).max(5).default(2),
      interestId: z.number().int().positive().optional(),
      // 后台定时任务传 true：只搜已到自己搜集周期（collectIntervalHours，
      // 默认 4 小时）的兴趣点；手动「开始离线搜集」不传，立即搜不受周期限制。
      respectInterval: z.boolean().default(false),
    }),
    response: z.object({
      searchedTitles: z.array(z.string()),
      candidateCount: z.number(),
      newCount: z.number(),
      message: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const all = await db.select().from(schema.interests);
      const enabled = all.filter((i) => i.enabled && (args.interestId ? true : i.collectSelected));
      const newHits = await db
        .select()
        .from(schema.interestHits)
        .where(and(eq(schema.interestHits.status, "new"), eq(schema.interestHits.confirmStatus, "pending")));
      // 每个兴趣点自己的提炼条数上限同时管搜集箱待确认数。满额不停更：
      // 本轮还能直接留 room 条；满了以后新条目分数比待确认里最低分的还高，
      // 就换掉最低分那条，留下的始终是目前分数最高的那批。
      const pendingByInterest = new Map<number, number>();
      for (const h of newHits) pendingByInterest.set(h.interestId, (pendingByInterest.get(h.interestId) ?? 0) + 1);
      const roomOf = (i: (typeof enabled)[number]) =>
        Math.max(0, i.refineLimit - (pendingByInterest.get(i.id) ?? 0));
      const sorted = [...enabled].sort(
        (a, b) => (a.lastSearchedAt?.getTime() ?? 0) - (b.lastSearchedAt?.getTime() ?? 0),
      );
      // 搜集周期：每个兴趣点默认每 4 小时搜一轮，可在参数设定里改成
      // 1–72 小时。后台定时任务每小时检查一次（respectInterval=true），
      // 只搜已到自己周期的；手动「开始离线搜集」不受周期限制。
      // 留 5 分钟容差，免得整点检查时差几秒错过、又等一小时。
      const nowMs = Date.now();
      const intervalDue = (i: (typeof enabled)[number]) =>
        !i.lastSearchedAt ||
        nowMs - i.lastSearchedAt.getTime() >= i.collectIntervalHours * 3600_000 - 5 * 60_000;
      const due = args.interestId
        ? sorted.filter((i) => i.id === args.interestId)
        : sorted.filter((i) => !args.respectInterval || intervalDue(i)).slice(0, args.limit);
      if (due.length === 0) {
        const notYetDue = args.respectInterval ? sorted.filter((i) => !intervalDue(i)) : [];
        return {
          searchedTitles: [],
          candidateCount: 0,
          newCount: 0,
          message:
            all.length === 0
              ? "还没有兴趣点，先录一个，Muse 就会在后台慢慢搜、提炼后存进离线搜集箱。"
              : !args.interestId && all.some((i) => i.enabled) && !all.some((i) => i.enabled && i.collectSelected)
                ? "还没有选中要搜集的兴趣点，点「离线提炼搜集」里「再按兴趣点限定」那一行最右边的「选择兴趣点」至少选一个，再开始搜集。"
                : args.interestId
                ? "这个兴趣点不在后台搜集中（可能已暂停或已删除）。"
                : notYetDue.length > 0
                    ? `还没到搜集周期：${notYetDue.map((i) => `「${i.title}」每 ${i.collectIntervalHours} 小时搜一次`).join("、")}，到了各自的周期后台会自动搜；不想等可点「开始离线搜集」。`
                    : "兴趣点都暂停了，恢复后才会继续搜集。",
        };
      }
      const [savedRows, hitRows, watchRows] = await Promise.all([
        db.select({ url: schema.savedItems.url }).from(schema.savedItems),
        db.select({ url: schema.interestHits.url }).from(schema.interestHits),
        db.select().from(schema.watchlist),
      ]);
      const followedHandles = watchRows
        .filter((w) => w.kind === "account")
        .map((w) => w.value.replace(/^@/, ""));
      const known = new Set([...savedRows, ...hitRows].map((r) => urlKey(r.url)));
      let totalNew = 0;
      let totalCandidates = 0;
      const searchedTitles: string[] = [];
      const notes: string[] = [];
      for (const interest of due) {
        const room = roomOf(interest);
        // 再按兴趣点限定：选中的兴趣点名字带进搜索，
        // 提炼时要求内容同时涉及它们（不选不限）。
        const scopeTerms = parseAccountHandles(interest.scopeInterestTitles);
        const scopedKeywords = scopeTerms.length > 0
          ? `${interest.keywords || interest.title} ${scopeTerms.join(" ")}`
          : interest.keywords || interest.title;
        // 账号范围：全部信息走大范围话题搜；限定已关注账号时逐账号定向搜，
        // 只收这些账号自己发布的内容（部分账号还要与当前关注列表取交集，
        // 已取消关注的不再算）。
        let raw: SearchResult[] = [];
        if (interest.accountScope === "all") {
          const queries = [
            ...new Set(
              [scopedKeywords, scopeTerms.length > 0 ? `${interest.title} ${scopeTerms.join(" ")}` : interest.title]
                .map((q) => q.trim())
                .filter(Boolean),
            ),
          ];
          const batches = await Promise.allSettled(queries.map((q) => runSearch(ctx, q, interest.mode)));
          for (const batch of batches) {
            if (batch.status === "fulfilled") raw.push(...batch.value);
          }
        } else {
          const followedSet = new Set(followedHandles.map((h) => h.toLowerCase()));
          const wanted =
            interest.accountScope === "followed_all"
              ? followedHandles
              : parseAccountHandles(interest.accountHandles).filter((h) => followedSet.has(h.toLowerCase()));
          if (wanted.length === 0) {
            notes.push(
              interest.accountScope === "followed_all"
                ? `「${interest.title}」限定只从已关注账号获取，但关注列表里还没有账号，先添加关注账号`
                : `「${interest.title}」选中的账号已不在关注列表里，先重新勾选要从哪些已关注账号获取`,
            );
            await db
              .update(schema.interests)
              .set({ lastSearchedAt: new Date(), lastFoundCount: 0, updatedAt: new Date() })
              .where(eq(schema.interests.id, interest.id));
            continue;
          }
          const targeted = await searchFollowedAccounts(ctx, wanted, scopedKeywords, interest.timeRange);
          raw = targeted.results;
          if (wanted.length > targeted.searchedHandles.length) {
            notes.push(
              `「${interest.title}」限定的账号有 ${wanted.length} 个，本轮先查前 ${targeted.searchedHandles.length} 个`,
            );
          }
        }
        // 去重（已入库/已推荐过的不再收，标题完全相同的只留一条）
        const candidates: SearchResult[] = [];
        const seenTitles = new Set<string>();
        for (const r of raw) {
          const key = urlKey(r.url);
          if (known.has(key)) continue;
          const titleKey = r.title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]/g, "").slice(0, 80);
          if (titleKey && seenTitles.has(titleKey)) continue;
          known.add(key);
          if (titleKey) seenTitles.add(titleKey);
          candidates.push(r);
        }
        // 发帖时间范围：按原帖 ID 时间戳/搜索时间标记判断，看不出时间的
        // 在限定范围内不收（选不限时间才收），免得把旧帖当新帖存进来。
        const cutoff = timeCutoffMs(interest);
        const inTime =
          cutoff === null
            ? candidates
            : candidates.filter((r) => {
                const at = publishedAtMs(r);
                return at !== null && at >= cutoff && at <= Date.now() + 3600_000;
              });
        totalCandidates += inTime.length;
        searchedTitles.push(interest.title);
        if (inTime.length === 0) {
          notes.push(
            candidates.length > 0 && cutoff !== null
              ? `「${interest.title}」搜到 ${candidates.length} 条候选，但都不在${TIME_RANGE_LABEL[interest.timeRange]}的发帖时间内（或看不出发帖时间），没有保存`
              : `「${interest.title}」这一轮没搜到新候选`,
          );
          await db
            .update(schema.interests)
            .set({ lastSearchedAt: new Date(), lastFoundCount: 0, updatedAt: new Date() })
            .where(eq(schema.interests.id, interest.id));
          continue;
        }
        // 提炼条数上限：候选不超过本轮可直接留的条数就全放进去；超过（或
        // 待确认已满额）就提炼打分，按综合分竞争——满额时新条目要比待确认
        // 里最低分的还高才能换掉它。候选很多时等距抽样送去打分，抽样数
        // 随上限放大但封顶，避免一轮打分没完没了。
        const poolCap = Math.min(240, Math.max(80, interest.refineLimit * 3));
        const pool =
          inTime.length <= poolCap
            ? inTime
            : Array.from({ length: poolCap }, (_, i) => inTime[Math.floor((i * inTime.length) / poolCap)]).filter(
                (r): r is SearchResult => Boolean(r),
              );
        const scored = await scoreCandidates(ctx, { ...interest, scopeTerms }, pool);
        let picks: RefinedPick[];
        if (inTime.length <= room) {
          const scoreByUrl = new Map(scored.picks.map((pick) => [urlKey(pick.result.url), pick]));
          picks = inTime
            .map(
              (r) =>
                scoreByUrl.get(urlKey(r.url)) ?? {
                  result: r,
                  reason: "",
                  // 提炼没评到这条时只按感受到的热度算，不硬加契合分
                  relevance: r.heatScore,
                  fitScore: 0,
                  freshnessScore: 0,
                  heatScore: r.heatScore,
                },
            )
            .sort((a, b) => b.relevance - a.relevance);
        } else if (!scored.ok) {
          notes.push(
            room === 0
              ? `「${interest.title}」待确认已满额，这一轮提炼打分没成功，没法和待确认里的最低分比较，未保存新条目，下一轮会再试`
              : `「${interest.title}」候选 ${inTime.length} 条超过本轮可留的 ${room} 条，但提炼这一步没成功，未提炼的结果没有保存，下一轮会再试`,
          );
          await db
            .update(schema.interests)
            .set({ lastSearchedAt: new Date(), lastFoundCount: 0, updatedAt: new Date() })
            .where(eq(schema.interests.id, interest.id));
          continue;
        } else {
          // 最多拿上限条新条目来竞争（满额时理论上可以整批换掉）
          picks = scored.picks.slice(0, interest.refineLimit);
        }
        // 设了兴趣点限定时，不涉及限定词的（契合分低）不留，
        // 哪怕候选没超过上限——限定就是限定。
        if (scopeTerms.length > 0 && scored.ok) {
          const before = picks.length;
          picks = picks.filter((pick) => pick.fitScore >= 16);
          if (picks.length < before) {
            notes.push(
              `「${interest.title}」有 ${before - picks.length} 条不涉及限定的兴趣点（${scopeTerms.join("、")}），没有保存`,
            );
          }
        }
        // 满额换位：待确认 + 新条目一起按综合分排，只留上限条数。
        // 新条目分数不高于待确认里最低分的就进不来（同分保留先来的）；
        // 被换掉的待确认按待删除处理，定期清理后同一链接不再重复推荐。
        const pendingHere = newHits.filter((h) => h.interestId === interest.id);
        const contenders: { score: number; pendingId: number | null; pick: RefinedPick | null }[] = [
          ...pendingHere.map((h) => ({ score: comparableScore(h), pendingId: h.id, pick: null })),
          ...picks.map((pick) => ({ score: pick.relevance, pendingId: null, pick })),
        ].sort(
          (a, b) =>
            b.score - a.score ||
            (a.pendingId === null ? 1 : 0) - (b.pendingId === null ? 1 : 0),
        );
        const kept = contenders.slice(0, interest.refineLimit);
        const keptPendingIds = new Set(
          kept.map((c) => c.pendingId).filter((id): id is number => id !== null),
        );
        const evictedIds = pendingHere.filter((h) => !keptPendingIds.has(h.id)).map((h) => h.id);
        picks = kept
          .map((c) => c.pick)
          .filter((pick): pick is RefinedPick => pick !== null)
          .sort((a, b) => b.relevance - a.relevance);
        if (room === 0 && picks.length === 0) {
          notes.push(
            `「${interest.title}」待确认已满额 ${interest.refineLimit} 条，这一轮新搜到的分数没有高于待确认里最低分的，没有换入`,
          );
        }
        if (evictedIds.length > 0) {
          await db
            .update(schema.interestHits)
            .set({ confirmStatus: "to_delete" })
            .where(inArray(schema.interestHits.id, evictedIds));
          notes.push(
            `「${interest.title}」待确认已满额，新条目分数更高，换掉了最低分的那 ${evictedIds.length} 条（按待删除处理，同一链接不再重复推荐），待确认里留下的始终是目前分数最高的那批`,
          );
        }
        if (picks.length > 0) {
          // 给要留下的新条目补图片/视频链接（候选靠后的可能还没补过）
          await enrichMedia(picks.map((pick) => pick.result), picks.length);
          await db.insert(schema.interestHits).values(
            [...picks].reverse().map((pick) => ({
              interestId: interest.id,
              title: pick.result.title,
              url: pick.result.url,
              source: pick.result.source,
              snippet: pick.result.snippet,
              kind: pick.result.kind,
              handle: pick.result.handle,
              publishedLabel: pick.result.publishedLabel,
              refineReason: pick.reason,
              relevance: pick.relevance,
              fitScore: pick.fitScore,
              freshnessScore: pick.freshnessScore,
              heatScore: pick.heatScore,
              imageUrl: pick.result.imageUrl,
              videoUrl: pick.result.videoUrl,
              videoPosterUrl: pick.result.videoPosterUrl,
              insertedAt: new Date(),
              insertedBy: "muse" as const,
              insertSource: "muse_offline" as const,
              confirmStatus: "pending" as const,
            })),
          );
        }
        totalNew += picks.length;
        await db
          .update(schema.interests)
          .set({
            lastSearchedAt: new Date(),
            lastFoundCount: picks.length,
            totalFoundCount: interest.totalFoundCount + picks.length,
            updatedAt: new Date(),
          })
          .where(eq(schema.interests.id, interest.id));
      }
      ctx.invalidateQueries();
      const base =
        searchedTitles.length > 0
          ? `这一轮按设定参数搜了 ${searchedTitles.length} 个兴趣点（符合发帖时间和账号范围的候选 ${totalCandidates} 条），提炼后存了 ${totalNew} 条进离线搜集箱待确认。`
          : "这一轮没有实际搜集。";
      return {
        searchedTitles,
        candidateCount: totalCandidates,
        newCount: totalNew,
        message: notes.length > 0 ? `${base}${notes.join("；")}。` : base,
      };
    },
  }),
  saveHit: defineAction({
    description: "把离线搜集箱里的一条新结果存进「已存信息」。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.interestHits).where(eq(schema.interestHits.id, args.id)).limit(1);
      const hit = rows[0];
      if (!hit) return { ok: false, message: "这条已经不在搜集箱里了。" };
      const interests = await db.select().from(schema.interests).where(eq(schema.interests.id, hit.interestId)).limit(1);
      const existing = await db.select().from(schema.savedItems).where(eq(schema.savedItems.url, hit.url)).limit(1);
      if (existing.length === 0) {
        await db.insert(schema.savedItems).values({
          title: hit.title,
          url: hit.url,
          source: hit.source,
          snippet: hit.snippet,
          kind: hit.kind,
          handle: hit.handle,
          originQuery: interests[0] ? `兴趣点：${interests[0].title}` : "离线搜集",
          note: hit.refineReason ? `Muse 提炼后留下的：${hit.refineReason}` : "",
          publishedLabel: hit.publishedLabel,
          imageUrl: hit.imageUrl,
          videoUrl: hit.videoUrl,
          videoPosterUrl: hit.videoPosterUrl,
          fitScore: hit.fitScore,
          freshnessScore: hit.freshnessScore,
          heatScore: hit.heatScore,
          // 保留 Muse 离线搜集时的原始入库时间和来源：是 Muse 在用户
          // 离线时推荐存入的，用户只是后来点收藏确认，筛选时仍算 Muse 存入。
          insertedAt: hit.insertedAt,
          insertedBy: hit.insertedBy === "unknown" ? "muse" : hit.insertedBy,
          insertSource: hit.insertSource === "legacy" ? "muse_offline" : hit.insertSource,
          userConfirmed: true,
        });
      }
      await db.update(schema.interestHits).set({ status: "saved", confirmStatus: "confirmed" }).where(eq(schema.interestHits.id, args.id));
      ctx.invalidateQueries();
      return { ok: true, message: existing.length ? "这条已经存好了，在「已存信息」里。" : "已存到「已存信息」。" };
    },
  }),

  dismissHit: defineAction({
    description: "把离线搜集箱里的一条推荐设为删除（确认字段改为待删除）：立刻不再出现，定期清理后同一链接不会被重复搜集进来；清理前可恢复。",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.update(schema.interestHits).set({ confirmStatus: "to_delete" }).where(eq(schema.interestHits.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  queryInfo: defineAction({
    description:
      "按用户想要的方式从「已存信息」里调出信息展示：「已存信息」统一存着用户自己搜索收藏的、Muse 按兴趣点离线搜集的、手动加入的全部信息。每条都带 insertedAt（插入时间）、insertedBy（user=用户手动搜索存入/muse=Muse存入，含用户离线时 Muse 按兴趣点推荐存入的）和 insertSource（细化渠道）。可按关键词、来源（mine=我搜的/claude=Muse存入的，可单独筛选出来/manual=手动加入）、类型（x_post=X原帖/aggregator=帖子聚合/report=相关报道）、状态（new=新搜集/todo=待看/important=重要/done=已研究）、标签、时间范围筛选，并按最新/最早/重要优先/账号/类型排序。用户在聊天里说想看某类信息时调用这个，把结果展示给他。",
    request: z.object({
      ...infoFilterFields,
      limit: z.number().int().min(1).max(100).default(30),
    }),
    response: z.object({
      total: z.number(),
      entries: z.array(infoEntrySchema),
      summary: z.string(),
    }),
    async handler(ctx, args) {
      const all = await loadInfoEntries(ctx);
      const filtered = filterEntries(all, args);
      const entries = filtered.slice(0, args.limit);
      const counts = {
        mine: all.filter((e) => e.sourceType === "mine").length,
        claude: all.filter((e) => e.sourceType === "claude").length,
        manual: all.filter((e) => e.sourceType === "manual").length,
      };
      return {
        total: filtered.length,
        entries,
        summary: `已存信息共 ${all.length} 条（我搜的 ${counts.mine}、Muse 搜集的 ${counts.claude}、手动加入 ${counts.manual}），符合本次条件 ${filtered.length} 条${entries.length < filtered.length ? `，先展示前 ${entries.length} 条` : ""}。`,
      };
    },
  }),

  createView: defineAction({
    description:
      "把一种看信息的方式保存为「我的视图」（筛选+排序+分组+显示密度），之后用户在 Xpert「已存信息」界面点一下就能按这个方式看。用户在聊天里说想以某种方式展示信息时，用这个帮他存好，并告诉他打开「已存信息」点视图名字即可。",
    request: z.object({
      name: z.string().trim().min(1, "给这个视图起个名字").max(60),
      ...infoFilterFields,
      group: z.enum(["none", "date", "handle", "source"]).default("none"),
      density: z.enum(["detail", "compact"]).default("detail"),
    }),
    response: z.object({ id: z.number(), alreadyExists: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { name, ...config } = args;
      const existing = await db.select().from(schema.savedViews);
      const found = existing.find((v) => v.name.toLowerCase() === name.toLowerCase());
      if (found) {
        await db
          .update(schema.savedViews)
          .set({ config: JSON.stringify(config) })
          .where(eq(schema.savedViews.id, found.id));
        ctx.invalidateQueries();
        return { id: found.id, alreadyExists: true };
      }
      const [inserted] = await db
        .insert(schema.savedViews)
        .values({ name, config: JSON.stringify(config) })
        .returning();
      if (!inserted) throw new Error("保存视图失败，请再试一次。");
      ctx.invalidateQueries();
      return { id: inserted.id, alreadyExists: false };
    },
  }),

  deleteView: defineAction({
    description: "删除一个保存的展示视图（信息本身不受影响）。",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    async handler(ctx, args): Promise<z.infer<typeof okResponse>> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.savedViews).where(eq(schema.savedViews.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  exportInfo: defineAction({
    description:
      "按筛选条件把「已存信息」里的信息导出成文档内容（Markdown/纯文本/CSV 表格），供用户在聊天里拿到后保存或转发。界面里还有 Excel、Word、PDF 等更多格式的一键导出。",
    request: z.object({
      ...infoFilterFields,
      format: z.enum(["markdown", "text", "csv"]).default("markdown"),
      includeSnippet: z.boolean().default(true),
      includeNotes: z.boolean().default(true),
    }),
    response: z.object({
      content: z.string(),
      count: z.number(),
      filename: z.string(),
      format: z.enum(["markdown", "text", "csv"]),
    }),
    async handler(ctx, args) {
      const all = await loadInfoEntries(ctx);
      const entries = filterEntries(all, args);
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      let content = "";
      let filename = `Xpert信息导出-${stamp}.md`;
      if (args.format === "csv") {
        filename = `Xpert信息导出-${stamp}.csv`;
        const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
        const rows = [
          ["标题", "账号", "类型", "来源", "搜索者", "确认状态", "状态", "标签", "摘要", "备注", "链接", "图片链接", "视频链接", "插入时间"].map(esc).join(","),
        ];
        for (const e of entries) {
          rows.push(
            [
              e.title,
              e.handle ? `@${e.handle}` : "",
              KIND_LABEL_SERVER[e.kind] ?? e.kind,
              e.originLabel,
              e.insertLabel,
              e.confirmLabel,
              STATUS_LABEL_SERVER[e.status] ?? e.status,
              e.tags,
              args.includeSnippet ? e.snippet : "",
              args.includeNotes ? e.note : "",
              e.url,
              e.imageUrl,
              e.videoUrl,
              e.insertedAt.slice(0, 16).replace("T", " "),
            ]
              .map(esc)
              .join(","),
          );
        }
        content = `﻿${rows.join("\r\n")}`;
      } else if (args.format === "text") {
        filename = `Xpert信息导出-${stamp}.txt`;
        const lines = [`Xpert 信息导出（共 ${entries.length} 条）`, ""];
        entries.forEach((e, i) => {
          lines.push(`${i + 1}. ${e.title}`);
          lines.push(
            `   ${e.handle ? `@${e.handle} · ` : ""}${KIND_LABEL_SERVER[e.kind] ?? e.kind} · ${e.originLabel} · ${e.insertLabel} · 插入于 ${e.insertedAt.slice(0, 16).replace("T", " ")} · 确认状态：${e.confirmLabel} · ${STATUS_LABEL_SERVER[e.status] ?? e.status}`,
          );
          if (args.includeSnippet && e.snippet) lines.push(`   ${e.snippet}`);
          if (args.includeNotes && (e.tags || e.note))
            lines.push(`   ${e.tags ? `标签：${e.tags}` : ""}${e.tags && e.note ? "；" : ""}${e.note ? `备注：${e.note}` : ""}`);
          lines.push(`   ${e.url}`);
          if (e.imageUrl) lines.push(`   图片：${e.imageUrl}`);
          if (e.videoUrl) lines.push(`   视频：${e.videoUrl}`);
          lines.push("");
        });
        content = lines.join("\n");
      } else {
        const lines = [`# Xpert 信息导出`, ``, `共 ${entries.length} 条`, ``];
        for (const e of entries) {
          lines.push(`## ${e.title}`);
          lines.push(
            `- ${e.handle ? `@${e.handle} · ` : ""}${KIND_LABEL_SERVER[e.kind] ?? e.kind} · ${e.originLabel} · ${e.insertLabel} · 插入于 ${e.insertedAt.slice(0, 16).replace("T", " ")} · 确认状态：${e.confirmLabel} · ${STATUS_LABEL_SERVER[e.status] ?? e.status}`,
          );
          if (args.includeSnippet && e.snippet) lines.push(`- 摘要：${e.snippet}`);
          if (args.includeNotes && e.tags) lines.push(`- 标签：${e.tags}`);
          if (args.includeNotes && e.note) lines.push(`- 备注：${e.note}`);
          lines.push(`- 链接：${e.url}`);
          if (e.imageUrl) lines.push(`- 图片：${e.imageUrl}`);
          if (e.videoUrl) lines.push(`- 视频：${e.videoUrl}`);
          lines.push(``);
        }
        content = lines.join("\n");
      }
      return { content, count: entries.length, filename, format: args.format };
    },
  }),

  bulkSaveItems: defineAction({
    description:
      "把用户在信息搜索里筛选后勾选的少量结果存入「已存信息」（单次最多 20 条，已存在的链接自动跳过）。不要把整批搜索结果无筛选地全部导入。入库时自动记录插入时间和搜索者来源：insertSource 默认 user_search（用户手动搜索后勾选存入）；如果是 Muse 自己搜索并存入的，必须传 insertSource=muse_chat，之后能把 Muse 存入的单独筛选出来。",
    request: z.object({
      originQuery: z.string().max(200).default(""),
      insertSource: insertSourceSchema.default("user_search"),
      status: statusSchema.default("todo"),
      tags: z.string().max(300).default(""),
      items: z
        .array(
          z.object({
            title: z.string().trim().min(1).max(500),
            url: z.string().trim().min(1).max(2000),
            source: z.string().max(200).default(""),
            snippet: z.string().max(4000).default(""),
            kind: kindSchema.default("report"),
            handle: z.string().max(50).nullable().default(null),
            publishedLabel: z.string().max(100).default(""),
            ...mediaRequestFields,
          }),
        )
        .min(1)
        .max(20),
    }),
    response: z.object({ savedCount: z.number(), alreadyCount: z.number(), cappedCount: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const existing = await db.select({ url: schema.savedItems.url }).from(schema.savedItems);
      const known = new Set(existing.map((r) => r.url.replace(/\/$/, "").toLowerCase()));
      // Muse 精选存入的先待确认，待确认上限 20 条，超出的先不存。
      let pendingAllowance =
        confirmStatusOf(args.insertSource) === "pending"
          ? Math.max(0, MAX_PENDING_AI - (await pendingAiCount(ctx)))
          : Number.POSITIVE_INFINITY;
      let savedCount = 0;
      let alreadyCount = 0;
      let cappedCount = 0;
      for (const item of args.items) {
        const key = item.url.replace(/\/$/, "").toLowerCase();
        if (known.has(key)) {
          alreadyCount += 1;
          continue;
        }
        if (pendingAllowance <= 0) {
          cappedCount += 1;
          continue;
        }
        pendingAllowance -= 1;
        known.add(key);
        await db.insert(schema.savedItems).values({
          title: item.title,
          url: item.url,
          source: item.source || hostOf(item.url),
          snippet: item.snippet,
          kind: item.kind,
          handle: item.handle,
          status: args.status,
          tags: args.tags,
          originQuery: args.originQuery,
          publishedLabel: item.publishedLabel,
          ...mediaInsertValues(item),
          insertedAt: new Date(),
          insertedBy: insertedByOf(args.insertSource),
          insertSource: args.insertSource,
          userConfirmed: insertedByOf(args.insertSource) !== "muse",
          confirmStatus: confirmStatusOf(args.insertSource),
        });
        savedCount += 1;
      }
      ctx.invalidateQueries();
      return { savedCount, alreadyCount, cappedCount };
    },
  }),

  setConfirmStatus: defineAction({
    description:
      "改一条信息的确认字段（三态）：confirmed=已确认留下，pending=待确认，to_delete=设为删除（立刻隐藏，定期清理任务真删，清理前可改回恢复）。entryType=saved 是已存信息里的条目，hit 是离线搜集箱里的AI推荐。用户在聊天里说这条留下/不要了/恢复时用这个；认可离线推荐留下请用 saveHit（会同时存进已存信息）。",
    request: z.object({
      entryType: z.enum(["saved", "hit"]),
      id: z.number().int().positive(),
      confirmStatus: confirmStatusSchema,
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (args.entryType === "saved") {
        const rows = await db.select({ id: schema.savedItems.id }).from(schema.savedItems).where(eq(schema.savedItems.id, args.id)).limit(1);
        if (!rows[0]) return { ok: false, message: "这条已经不在已存信息里了，可能已被定期清理删掉。" };
        await db
          .update(schema.savedItems)
          .set({ confirmStatus: args.confirmStatus, userConfirmed: args.confirmStatus === "confirmed", updatedAt: new Date() })
          .where(eq(schema.savedItems.id, args.id));
      } else {
        const rows = await db.select({ id: schema.interestHits.id, status: schema.interestHits.status }).from(schema.interestHits).where(eq(schema.interestHits.id, args.id)).limit(1);
        if (!rows[0] || rows[0].status !== "new") return { ok: false, message: "这条推荐已经处理过了，可能已被定期清理。" };
        await db
          .update(schema.interestHits)
          .set({ confirmStatus: args.confirmStatus === "confirmed" ? "pending" : args.confirmStatus })
          .where(eq(schema.interestHits.id, args.id));
        if (args.confirmStatus === "confirmed") {
          return { ok: false, message: "离线推荐认可留下要用 saveHit 存进已存信息，这样才会真正留下。" };
        }
      }
      ctx.invalidateQueries();
      return {
        ok: true,
        message:
          args.confirmStatus === "to_delete"
            ? "已设为待删除，不再显示；定期清理任务会真正删掉，清理前可恢复。"
            : args.confirmStatus === "confirmed"
              ? "已确认，留在已存信息里。"
              : "已恢复为待确认，等你确认留下还是删除。",
      };
    },
  }),

  purgeMarkedForDeletion: defineAction({
    description:
      "清空垃圾桶：真正删掉所有确认字段为待删除（to_delete）的信息（标不认可只是进垃圾桶，每天早上自动清空，界面「已存信息」上面的「清空垃圾桶」按钮点一下马上清，清掉不能恢复）——已存信息里的条目物理删除并解除研究主题挂载；离线推荐清掉内容、只留一行链接记录防止同一链接再被推荐。由每天早上的定时任务自动调用，用户点「清空垃圾桶」也可手动立即清理。",
    request: z.object({}),
    response: z.object({ purgedSaved: z.number(), purgedHits: z.number(), message: z.string() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const markedSaved = await db
        .select({ id: schema.savedItems.id })
        .from(schema.savedItems)
        .where(eq(schema.savedItems.confirmStatus, "to_delete"));
      if (markedSaved.length > 0) {
        const ids = markedSaved.map((r) => r.id);
        await db.batch([
          db.delete(schema.researchItems).where(inArray(schema.researchItems.itemId, ids)),
          db.delete(schema.savedItems).where(inArray(schema.savedItems.id, ids)),
        ]);
      }
      const markedHits = await db
        .select({ id: schema.interestHits.id })
        .from(schema.interestHits)
        .where(and(eq(schema.interestHits.status, "new"), eq(schema.interestHits.confirmStatus, "to_delete")));
      if (markedHits.length > 0) {
        await db
          .update(schema.interestHits)
          .set({ status: "dismissed", snippet: "", refineReason: "" })
          .where(inArray(schema.interestHits.id, markedHits.map((r) => r.id)));
      }
      ctx.invalidateQueries();
      const total = markedSaved.length + markedHits.length;
      return {
        purgedSaved: markedSaved.length,
        purgedHits: markedHits.length,
        message: total > 0 ? `定期清理完成：真正删掉了 ${total} 条设为删除的信息。` : "没有设为删除的信息，不用清理。",
      };
    },
  }),

  enrichExistingMedia: defineAction({
    description:
      "给已存信息和离线搜集箱里还没有图片/视频链接的旧条目补链接：打开每条的公开页面读封面图/视频直链标签，只补空缺、不覆盖已有的，数据库只存链接不存文件。升级后自动跑一轮，也可手动再跑补剩下的。",
    request: z.object({ limit: z.number().int().min(1).max(300).default(160) }),
    response: z.object({ checked: z.number(), filled: z.number(), message: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [items, hits] = await Promise.all([
        db.select().from(schema.savedItems),
        db
          .select()
          .from(schema.interestHits)
          .where(and(eq(schema.interestHits.status, "new"), eq(schema.interestHits.confirmStatus, "pending"))),
      ]);
      type Target = {
        table: "saved" | "hit";
        id: number;
        url: string;
        imageUrl: string;
        videoUrl: string;
        videoPosterUrl: string;
      };
      const targets: Target[] = [
        ...hits.map((h) => ({
          table: "hit" as const,
          id: h.id,
          url: h.url,
          imageUrl: h.imageUrl,
          videoUrl: h.videoUrl,
          videoPosterUrl: h.videoPosterUrl,
        })),
        ...items
          .filter((i) => i.confirmStatus !== "to_delete")
          .map((i) => ({
            table: "saved" as const,
            id: i.id,
            url: i.url,
            imageUrl: i.imageUrl,
            videoUrl: i.videoUrl,
            videoPosterUrl: i.videoPosterUrl,
          })),
      ]
        .filter((t) => !t.imageUrl || !t.videoUrl)
        .slice(0, args.limit);
      let filled = 0;
      let cursor = 0;
      const workers = Array.from({ length: Math.min(8, targets.length) }, async () => {
        while (cursor < targets.length) {
          const target = targets[cursor];
          cursor += 1;
          if (!target) continue;
          const found = await fetchPageMedia(target.url).catch(() => EMPTY_MEDIA);
          const patch: { imageUrl?: string; videoUrl?: string; videoPosterUrl?: string } = {};
          if (!target.imageUrl && found.imageUrl) patch.imageUrl = found.imageUrl;
          if (!target.videoUrl && found.videoUrl) patch.videoUrl = found.videoUrl;
          if (!target.videoPosterUrl && found.videoPosterUrl) patch.videoPosterUrl = found.videoPosterUrl;
          if (Object.keys(patch).length === 0) continue;
          if (target.table === "hit") {
            await db.update(schema.interestHits).set(patch).where(eq(schema.interestHits.id, target.id));
          } else {
            await db.update(schema.savedItems).set(patch).where(eq(schema.savedItems.id, target.id));
          }
          filled += 1;
        }
      });
      await Promise.allSettled(workers);
      ctx.invalidateQueries();
      return {
        checked: targets.length,
        filled,
        message:
          targets.length === 0
            ? "已存信息和离线搜集箱里的条目都已经有图片/视频链接了，不用补。"
            : `检查了 ${targets.length} 条还没有图片/视频链接的旧条目，给其中 ${filled} 条补上了链接（只存链接，卡片上会显示缩略图/视频）。`,
      };
    },
  }),

  pendingConfirmations: defineAction({
    description:
      "查看AI精选待确认的信息清单（清单列最近 20 条；兴趣点离线搜集的待确认数由每个兴趣点设定的提炼条数上限管，Muse 聊天直接存入的待确认上限 20 条）：返回待确认总数、最近插入时间、待删除数和每条的标题/来源/插入时间。定点通知任务和用户问「有什么等我确认」时用这个，再提醒用户上线到「已存信息·AI推荐给我的」逐条确认留下还是设为删除。",
    request: z.object({}),
    response: z.object({
      pendingCount: z.number(),
      pendingCap: z.number(),
      toDeleteCount: z.number(),
      latestInsertedAt: z.string().nullable(),
      entries: z.array(
        z.object({
          entryType: z.enum(["saved", "hit"]),
          id: z.number(),
          title: z.string(),
          url: z.string(),
          insertLabel: z.string(),
          insertedAt: z.string(),
        }),
      ),
      summary: z.string(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [saved, hits, markedSaved, markedHits] = await Promise.all([
        db.select().from(schema.savedItems).where(and(eq(schema.savedItems.insertedBy, "muse"), eq(schema.savedItems.confirmStatus, "pending"))),
        db.select().from(schema.interestHits).where(and(eq(schema.interestHits.status, "new"), eq(schema.interestHits.confirmStatus, "pending"))),
        db.select({ id: schema.savedItems.id }).from(schema.savedItems).where(eq(schema.savedItems.confirmStatus, "to_delete")),
        db.select({ id: schema.interestHits.id }).from(schema.interestHits).where(and(eq(schema.interestHits.status, "new"), eq(schema.interestHits.confirmStatus, "to_delete"))),
      ]);
      const entries = [
        ...saved.map((i) => ({
          entryType: "saved" as const, id: i.id, title: i.title, url: i.url,
          insertLabel: INSERT_SOURCE_LABEL[i.insertSource] ?? "Muse存入",
          insertedAt: i.insertedAt.toISOString(),
        })),
        ...hits.map((h) => ({
          entryType: "hit" as const, id: h.id, title: h.title, url: h.url,
          insertLabel: INSERT_SOURCE_LABEL[h.insertSource] ?? "Muse 离线搜集推荐存入",
          insertedAt: h.insertedAt.toISOString(),
        })),
      ].sort((a, b) => b.insertedAt.localeCompare(a.insertedAt)).slice(0, MAX_PENDING_AI);
      const latest = entries[0]?.insertedAt ?? null;
      return {
        pendingCount: saved.length + hits.length,
        pendingCap: MAX_PENDING_AI,
        toDeleteCount: markedSaved.length + markedHits.length,
        latestInsertedAt: latest,
        entries,
        summary:
          entries.length > 0
            ? `有 ${saved.length + hits.length} 条AI精选信息待确认，最近一条插入于 ${latest}。请提醒用户到 Xpert「已存信息·AI推荐给我的」逐条确认：认可留下，或设为删除（定期清理真删）。`
            : "没有待确认的AI精选信息，不用提醒用户。",
      };
    },
  }),
} satisfies ActionsModule;
