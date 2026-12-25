import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const savedItems = sqliteTable("saved_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  url: text("url").notNull(),
  source: text("source").notNull().default(""),
  snippet: text("snippet").notNull().default(""),
  kind: text("kind", { enum: ["x_post", "aggregator", "report", "manual"] })
    .notNull()
    .default("report"),
  handle: text("handle"),
  tags: text("tags").notNull().default(""),
  status: text("status", { enum: ["todo", "important", "done"] })
    .notNull()
    .default("todo"),
  note: text("note").notNull().default(""),
  originQuery: text("origin_query").notNull().default(""),
  publishedLabel: text("published_label").notNull().default(""),
  // 图片/视频只存链接，不存文件本身：imageUrl=帖子图片或页面封面图链接；
  // videoUrl=能直接播放的视频链接（mp4 等，拿不到为空，界面用封面图+
  // 点击打开原帖）；videoPosterUrl=视频封面图链接。旧数据为空，界面不显示图。
  imageUrl: text("image_url").notNull().default(""),
  videoUrl: text("video_url").notNull().default(""),
  videoPosterUrl: text("video_poster_url").notNull().default(""),
  // 提炼综合分的分项（总分 100 = 契合 40 + 新鲜有用 20 + 感受到的热度 40）：
  // 热度是公开搜索里反复出现/被多处转载的间接热度，不是 X 官方数据。
  // 非提炼存入的条目为 0。
  fitScore: integer("fit_score").notNull().default(0),
  freshnessScore: integer("freshness_score").notNull().default(0),
  heatScore: integer("heat_score").notNull().default(0),
  // 入库来源标记：这条信息是什么时候存进来的、搜索者/存入者是谁。
  // insertedBy: user=用户手动搜索后存入（或手动粘贴），muse=Muse 存入
  // （含用户离线时按兴趣点搜集推荐的），unknown=旧数据无法判断。
  // insertSource 细化渠道：user_search/user_manual/muse_offline/muse_chat/muse_refine/legacy。
  insertedAt: integer("inserted_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  insertedBy: text("inserted_by", { enum: ["user", "muse", "unknown"] })
    .notNull()
    .default("unknown"),
  insertSource: text("insert_source", {
    enum: ["user_search", "user_manual", "muse_offline", "muse_chat", "muse_refine", "muse_watch", "legacy"],
  })
    .notNull()
    .default("legacy"),
  // 用户是否已确认留下：Muse 自动存入的先为 false（待确认，界面提醒用户
  // 查看确认是不是留在已存信息里，认可点留下、不认可删除）；用户自己
  // 存入的、和用户点收藏确认的离线推荐为 true。
  userConfirmed: integer("user_confirmed", { mode: "boolean" }).notNull().default(true),
  // 确认字段三态：confirmed=已确认（用户自己存入的默认已确认，或认可AI推荐留下）；
  // pending=待确认（AI精选先存进来、等用户上线或定点通知后确认）；
  // to_delete=删除（用户不认可/不要了，先标记隐藏，定期清理任务真删）。
  // userConfirmed 与它同步保留（confirmed 时为 true），兼容旧界面逻辑。
  confirmStatus: text("confirm_status", { enum: ["confirmed", "pending", "to_delete"] })
    .notNull()
    .default("confirmed"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const researchTopics = sqliteTable("research_topics", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  question: text("question").notNull().default(""),
  brief: text("brief").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const researchItems = sqliteTable("research_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  topicId: integer("topic_id").notNull(),
  itemId: integer("item_id").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const watchlist = sqliteTable("watchlist", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // 只关注账号；话题就是已录入的兴趣点，不再单独关注话题（旧 keyword 行
  // 已由迁移 0013 转成兴趣点）。enum 保留 keyword 仅为兼容旧数据读取。
  kind: text("kind", { enum: ["account", "keyword"] }).notNull().default("account"),
  value: text("value").notNull(),
  lastSearchedAt: integer("last_searched_at", { mode: "timestamp_ms" }),
  // 关注账号后面的「新帖自动入库」开关，默认打开：用户离线时后台轮流
  // 检查开着的账号，搜到没存过的新原帖就自动存进已存信息；关掉的账号
  // 只在用户手动点「搜最新动态」时看。关键词没有这个开关。
  autoSaveNewPosts: integer("auto_save_new_posts", { mode: "boolean" }).notNull().default(true),
  lastAutoCheckedAt: integer("last_auto_checked_at", { mode: "timestamp_ms" }),
  autoSavedCount: integer("auto_saved_count").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// 自动入库见过的帖子链接：已经自动存过、或首次检查时记下的旧帖，
// 之后不再重复存（用户把自动存入的删掉，也不会被再塞回来）。
export const autoSavedSeen = sqliteTable("auto_saved_seen", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  urlKey: text("url_key").notNull().unique(),
  handle: text("handle").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const searchHistory = sqliteTable("search_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  query: text("query").notNull(),
  mode: text("mode").notNull().default("all"),
  resultCount: integer("result_count").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// 用户预先录入的兴趣点：Muse 在后台轮流慢慢搜，结果进 interest_hits。
export const interests = sqliteTable("interests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  keywords: text("keywords").notNull().default(""),
  note: text("note").notNull().default(""),
  mode: text("mode", { enum: ["all", "account", "trending", "chinese"] })
    .notNull()
    .default("all"),
  // 离线提炼搜集参数（每个兴趣点各自设定）：
  // refineLimit=提炼条数上限，用户设定多少每轮最多留多少（默认 50）；
  // 候选少于上限全放进离线搜集箱，超过则提炼打分删掉质量低的、只留上限条数，
  // 搜集箱里这个兴趣点的待确认攒到上限也暂停，确认一批才继续，防几千条灌库。
  refineLimit: integer("refine_limit").notNull().default(50),
  // 搜集周期（小时）：默认每 4 小时搜一轮，用户可在参数设定界面改成
  // 其他时间（1–72 小时）；后台每小时检查一次，到了这个兴趣点自己的
  // 周期才搜它。「立即提炼搜集」手动触发不受周期限制。
  collectIntervalHours: integer("collect_interval_hours").notNull().default(4),
  // 发帖时间范围：默认最近一天；since=从 timeStart（ISO 时间）到现在；all=不限。
  timeRange: text("time_range", {
    enum: ["last_1h", "last_6h", "last_1d", "last_3d", "last_7d", "last_30d", "since", "all"],
  })
    .notNull()
    .default("last_1d"),
  timeStart: text("time_start"),
  // 账号范围：all=全部信息；followed_all=只从全部已关注账号（关注列表）获取；
  // followed_some=只从选中的部分已关注账号获取，accountHandles 为 JSON 数组存账号名。
  accountScope: text("account_scope", { enum: ["all", "followed_all", "followed_some"] })
    .notNull()
    .default("all"),
  accountHandles: text("account_handles").notNull().default("[]"),
  // 再按兴趣点限定（可多选，每一个都是可选项，不选不限）：
  // scopeInterestTitles=选中的已添加兴趣点名字。搜集时把这些词带进搜索并
  // 在提炼时要求内容同时涉及它们，不涉及的打低分/不留。
  // scopeKeywords 为旧列：已关注的话题就是已录入的兴趣点，关注话题已去掉，
  // 该列不再使用（迁移 0013 清空，写入时恒为 '[]'）。
  scopeInterestTitles: text("scope_interest_titles").notNull().default("[]"),
  scopeKeywords: text("scope_keywords").notNull().default("[]"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  // 离线提炼搜集的兴趣点范围：默认选中（全部兴趣点都搜），用户可在
  // 离线提炼搜集模块里只选一部分；没选中的不搜（手动开始和后台都一样），
  // 选择存下来，下次打开还是这样。
  collectSelected: integer("collect_selected", { mode: "boolean" }).notNull().default(true),
  lastSearchedAt: integer("last_searched_at", { mode: "timestamp_ms" }),
  lastFoundCount: integer("last_found_count").notNull().default(0),
  totalFoundCount: integer("total_found_count").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// 用户保存的展示视图：筛选+排序+分组的组合，用户在界面上或聊天里定好，
// 之后一键按自己的方式看已存信息。config 为 JSON 字符串。
export const savedViews = sqliteTable("saved_views", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  config: text("config").notNull().default("{}"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// 离线搜集箱：后台按兴趣点搜到的新结果，等用户回来挑（收藏/忽略）。
export const interestHits = sqliteTable("interest_hits", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  interestId: integer("interest_id").notNull(),
  title: text("title").notNull(),
  url: text("url").notNull(),
  source: text("source").notNull().default(""),
  snippet: text("snippet").notNull().default(""),
  kind: text("kind", { enum: ["x_post", "aggregator", "report", "manual"] })
    .notNull()
    .default("report"),
  handle: text("handle"),
  publishedLabel: text("published_label").notNull().default(""),
  // Muse 提炼后才入库：为什么这条对用户有用（提炼理由）与综合分 0-100
  // （契合 40 + 新鲜有用 20 + 感受到的热度 40；旧数据 relevance 是旧贴合度，
  // 分项为 0，界面按旧说法显示）。
  refineReason: text("refine_reason").notNull().default(""),
  relevance: integer("relevance").notNull().default(0),
  fitScore: integer("fit_score").notNull().default(0),
  freshnessScore: integer("freshness_score").notNull().default(0),
  heatScore: integer("heat_score").notNull().default(0),
  // 图片/视频只存链接（同 saved_items），不存文件本身。
  imageUrl: text("image_url").notNull().default(""),
  videoUrl: text("video_url").notNull().default(""),
  videoPosterUrl: text("video_poster_url").notNull().default(""),
  // 入库来源标记（同 saved_items）：离线搜集箱里的都是 Muse 在用户
  // 离线时按兴趣点搜集、提炼后推荐存入的，insertedBy 恒为 muse。
  insertedAt: integer("inserted_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  insertedBy: text("inserted_by", { enum: ["user", "muse", "unknown"] })
    .notNull()
    .default("unknown"),
  insertSource: text("insert_source", {
    enum: ["user_search", "user_manual", "muse_offline", "muse_chat", "muse_refine", "muse_watch", "legacy"],
  })
    .notNull()
    .default("legacy"),
  status: text("status", { enum: ["new", "saved", "dismissed"] })
    .notNull()
    .default("new"),
  // 确认字段三态（同 saved_items）：离线推荐先存进来时 pending 待确认；
  // 用户认可收藏后 confirmed；不认可设 to_delete，定期清理（清理后保留
  // 一行 dismissed 链接记录，防止同一链接再被推荐存入）。
  confirmStatus: text("confirm_status", { enum: ["confirmed", "pending", "to_delete"] })
    .notNull()
    .default("pending"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
