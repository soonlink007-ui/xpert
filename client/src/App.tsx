import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import {
  Bookmark,
  BookmarkCheck,
  BookOpenText,
  Check,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  Eye,
  FlaskConical,
  History,
  Inbox,
  LayoutList,
  Languages,
  Link2,
  ChevronDown,
  CircleHelp,
  List,
  MessageCircle,
  Flame,
  Moon,
  Pencil,
  Play,
  Plus,
  Search,
  Send,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import {
  EXPORT_FORMATS,
  buildText,
  exportEntries,
  type ExportEntry,
  type ExportFormat,
} from "./exporters";

const FIELDS = actionFields<typeof Actions>();

/* 项目版本号：2026-12-23 定为 V1.0；以后每升一个版本加 0.1（V1.1、V1.2……），
   改版时只改这里，问号说明里显示的版本号随之更新。 */
const APP_VERSION = "V2.9";

type State = ApiResponse<typeof api, "getState">;
type SavedItem = State["items"][number];
type Topic = State["topics"][number];
type Interest = State["interests"][number];
type Hit = State["hits"][number];
type SearchData = ApiResponse<typeof api, "searchX">;
type SearchResult = SearchData["results"][number];
type DiscoveredAccount = SearchData["accounts"][number];
type Mode = "all" | "account" | "trending" | "chinese" | "accounts";
type Tab = "search" | "interests" | "library" | "research";

const MODES: { id: Mode; label: string }[] = [
  { id: "all", label: "全部线索" },
  { id: "account", label: "账号动态" },
  { id: "trending", label: "热门话题" },
  { id: "chinese", label: "中文热点" },
  { id: "accounts", label: "搜X账号" },
];

const KIND_LABEL: Record<string, string> = {
  x_post: "X 原帖",
  aggregator: "帖子聚合",
  report: "相关报道",
  manual: "手动加入",
};

const STATUS_LABEL: Record<string, string> = {
  new: "新搜集",
  todo: "待看",
  important: "重要",
  done: "已研究",
};

/* 已存信息的看法：筛选 + 排序 + 分组 + 显示密度，可保存为「我的视图」 */
type LibConfig = {
  keyword: string;
  source: "all" | "mine" | "user" | "claude" | "manual";
  kind: "all" | "x_post" | "aggregator" | "report" | "manual";
  status: "all" | "new" | "todo" | "important" | "done";
  tag: string;
  timeRange: "all" | "today" | "week" | "month";
  sort: "newest" | "oldest" | "important" | "handle" | "kind";
  group: "none" | "date" | "handle" | "source";
  density: "detail" | "compact";
  pendingOnly: boolean;
};

const DEFAULT_LIB_CONFIG: LibConfig = {
  keyword: "",
  source: "all",
  kind: "all",
  status: "all",
  tag: "",
  timeRange: "all",
  sort: "newest",
  group: "none",
  density: "detail",
  pendingOnly: false,
};

const SUGGESTIONS: { label: string; query: string; mode: Mode }[] = [
  { label: "搜X账号：人工智能", query: "人工智能", mode: "accounts" },
  { label: "AI 热门帖子", query: "AI", mode: "trending" },
  { label: "@OpenAI 动态", query: "@OpenAI", mode: "account" },
  { label: "@elonmusk 动态", query: "@elonmusk", mode: "account" },
  { label: "中文 AI 热点", query: "AI", mode: "chinese" },
  { label: "机器人热门", query: "机器人", mode: "chinese" },
];

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/* 入库来源：搜索者是我手动搜索存入的，还是 Muse 存入的（含我离线时
   Muse 按兴趣点搜集、提炼后推荐存入的）。每条都带插入时间，可按来源筛选。 */
const INSERT_SOURCE_LABEL: Record<string, string> = {
  user_search: "我手动搜索存入",
  user_manual: "我手动加入",
  muse_offline: "Muse 离线搜集推荐存入",
  muse_chat: "Muse 聊天时存入",
  muse_refine: "Muse 提炼后存入",
  muse_watch: "Muse 关注账号新帖自动存入",
  legacy: "来源未记录",
};

function fmtInsertedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/* 谁存入的一眼看清：Muse 自动存入的蓝徽标，我自己存入的灰徽标 */
function InsertBadge({ insertedBy }: { insertedBy: string }) {
  if (insertedBy === "muse")
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--accent)] px-1.5 py-px text-[11px] font-bold leading-4 text-white">
        <Sparkles className="h-3 w-3" aria-hidden="true" /> Muse存入
      </span>
    );
  if (insertedBy === "user")
    return (
      <span className="inline-flex shrink-0 items-center rounded-md bg-[var(--bg)] px-1.5 py-px text-[11px] font-semibold leading-4 text-[var(--dim)] border border-[var(--border)]">
        我存入
      </span>
    );
  return null;
}

function KindBadge({ kind }: { kind: string }) {
  const styles: Record<string, string> = {
    x_post: "bg-[var(--accent)] text-white",
    aggregator: "bg-[var(--accent-soft)] text-[var(--accent)]",
    report: "bg-[var(--bg)] text-[var(--dim)] border border-[var(--border)]",
    manual: "bg-[var(--amber)] text-white",
  };
  return (
    <span className={`inline-flex shrink-0 items-center rounded-md px-1.5 py-px text-[11px] font-semibold leading-4 ${styles[kind] ?? styles.report}`}>
      {KIND_LABEL[kind] ?? kind}
    </span>
  );
}

function AvatarBlock({
  handle,
  source,
  small = false,
}: {
  handle: string | null;
  source: string;
  small?: boolean;
}) {
  const letter = (handle ?? source ?? "X").replace(/^@/, "").charAt(0).toUpperCase() || "X";
  return (
    <div
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] font-black text-[var(--accent)] ${
        small ? "h-7 w-7 text-xs" : "h-10 w-10 text-base"
      }`}
    >
      {letter}
    </div>
  );
}


/* 分数徽标：推荐条目当前分数（0-100）显眼但不占地方。
   综合分 100 = 契合 40 + 新鲜有用 20 + 感受到的热度 40，有分项就顺带显示；
   只有热度分（搜索时存入的）显示热度；旧条目只有旧贴合度就按旧说法显示；
   没有分数不显示。 */
function ScoreBadge(props: {
  relevance?: number;
  fitScore?: number;
  freshnessScore?: number;
  heatScore?: number;
  compact?: boolean;
}) {
  const fit = props.fitScore ?? 0;
  const fresh = props.freshnessScore ?? 0;
  const heat = props.heatScore ?? 0;
  if (fit + fresh > 0) {
    const total = props.relevance ?? fit + fresh + heat;
    return (
      <span className="inline-flex shrink-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
        <span className="inline-flex items-center rounded-md bg-[var(--accent)] px-1.5 py-px text-[11px] font-black leading-4 text-white">
          综合分 {total}
        </span>
        {!props.compact && (
          <span className="text-[11px] font-semibold text-[var(--dim)]">
            契合 {fit}/40 · 有用 {fresh}/20 · 热度 {heat}/40
          </span>
        )}
      </span>
    );
  }
  if (heat > 0) {
    return (
      <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-[var(--amber)] px-1.5 py-px text-[11px] font-black leading-4 text-white">
        <Flame className="h-3 w-3" aria-hidden="true" /> 热度 +{heat}
      </span>
    );
  }
  if ((props.relevance ?? 0) > 0) {
    return (
      <span className="inline-flex shrink-0 items-center rounded-md bg-[var(--accent)] px-1.5 py-px text-[11px] font-black leading-4 text-white">
        贴合度 {props.relevance}
      </span>
    );
  }
  return null;
}

/* 搜索结果的热度标记：在公开搜索里反复出现/被多处转载的间接热度，
   不是 X 官方浏览/转发数。 */
function HeatBadge({ heatScore, repeatCount }: { heatScore?: number; repeatCount?: number }) {
  if (!heatScore || heatScore <= 0) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-[var(--amber)] px-1.5 py-px text-[11px] font-black leading-4 text-white">
      <Flame className="h-3 w-3" aria-hidden="true" /> 热度 +{heatScore}
      {repeatCount && repeatCount > 1 ? ` · 多处出现×${repeatCount}` : ""}
    </span>
  );
}

type MediaProps = {
  title: string;
  url: string;
  imageUrl?: string;
  videoUrl?: string;
  videoPosterUrl?: string;
};

/* 图片/视频显示：数据库只存链接，这里按链接显示。
   图片显示缩略图、点开原帖，加载失败自动隐藏。
   视频有可播放直链就内嵌播放：先边看边播，网速跟不上（卡住几秒）就
   整段下载到本机内存再播（短视频不卡顿；太长/下载不了就继续边播，
   也可打开原帖）。拿不到直链只有封面图时，封面加点开原帖看视频。 */
function MediaBlock(props: MediaProps) {
  const imageUrl = props.imageUrl ?? "";
  const videoUrl = props.videoUrl ?? "";
  const poster = props.videoPosterUrl || imageUrl;
  const [hlsOk] = useState(() => {
    try {
      return !!document.createElement("video").canPlayType("application/vnd.apple.mpegurl");
    } catch {
      return false;
    }
  });
  const isHls = /\.m3u8(?:[?#]|$)/i.test(videoUrl);
  // m3u8 分片流只有浏览器原生支持时才内嵌播；不支持就封面+打开原帖，不留播不了的空播放器
  const playable =
    videoUrl !== "" &&
    !((isHls && !hlsOk)) &&
    (/\.(?:mp4|webm|mov|m3u8)(?:[?#]|$)/i.test(videoUrl) || videoUrl.includes("video.twimg.com"));
  const [playFailed, setPlayFailed] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [blobUrl, setBlobUrl] = useState("");
  const [downloadState, setDownloadState] = useState<"" | "downloading" | "done" | "failed">("");
  const [progress, setProgress] = useState<number | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stallTimer = useRef<number | null>(null);
  const triedDownload = useRef(false);
  const resumeAt = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      if (stallTimer.current) window.clearTimeout(stallTimer.current);
      abortRef.current?.abort();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    },
    [blobUrl],
  );

  if (!playable && !poster) return null;
  if (imgError && !playable) return null;

  const startWholeDownload = async () => {
    // m3u8 是分片流，长视频保持边播，不整段下载
    if (triedDownload.current || blobUrl || /\.m3u8(?:[?#]|$)/i.test(videoUrl)) return;
    triedDownload.current = true;
    setDownloadState("downloading");
    setProgress(null);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await fetch(videoUrl, { signal: ctrl.signal });
      if (!res.ok || !res.body) throw new Error("download failed");
      const total = Number(res.headers.get("content-length") ?? 0);
      // 太长就不整段下载，继续边播（或打开原帖）
      if (total > 80 * 1024 * 1024) throw new Error("too large");
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.byteLength;
        if (received > 80 * 1024 * 1024) throw new Error("too large");
        if (total > 0) setProgress(Math.min(99, Math.floor((received / total) * 100)));
      }
      resumeAt.current = videoRef.current?.currentTime ?? 0;
      const blob = new Blob(chunks as BlobPart[], {
        type: res.headers.get("content-type") || "video/mp4",
      });
      setBlobUrl(URL.createObjectURL(blob));
      setDownloadState("done");
      setProgress(100);
    } catch {
      if (!ctrl.signal.aborted) setDownloadState("failed");
    }
  };

  const onStall = () => {
    if (blobUrl || downloadState === "downloading" || triedDownload.current) return;
    if (stallTimer.current) window.clearTimeout(stallTimer.current);
    stallTimer.current = window.setTimeout(() => void startWholeDownload(), 3500);
  };
  const onPlayingNow = () => {
    if (stallTimer.current) window.clearTimeout(stallTimer.current);
  };

  if (playing && playable && !playFailed) {
    return (
      <div className="mt-2">
        <video
          ref={videoRef}
          src={blobUrl || videoUrl}
          poster={poster || undefined}
          controls
          autoPlay
          playsInline
          preload="auto"
          aria-label={`播放视频：${props.title}`}
          className="max-h-[420px] w-full rounded-xl bg-black"
          onWaiting={onStall}
          onStalled={onStall}
          onPlaying={onPlayingNow}
          onCanPlay={onPlayingNow}
          onLoadedMetadata={() => {
            const el = videoRef.current;
            if (el && blobUrl && resumeAt.current > 0) {
              el.currentTime = resumeAt.current;
              resumeAt.current = 0;
            }
          }}
          onError={() => {
            if (blobUrl || triedDownload.current || isHls) {
              setPlayFailed(true);
              setPlaying(false);
            } else {
              void startWholeDownload();
            }
          }}
        />
        {downloadState === "downloading" && (
          <p role="status" className="mt-1 text-xs font-semibold text-[var(--dim)]">
            网速跟不上，正在整段下载后播放{progress !== null ? `…${progress}%` : "…"}
          </p>
        )}
        {downloadState === "done" && (
          <p role="status" className="mt-1 text-xs font-semibold text-[var(--dim)]">
            已整段下载到本机内存播放，不卡顿。
          </p>
        )}
        {downloadState === "failed" && (
          <p role="status" className="mt-1 text-xs font-semibold text-[var(--dim)]">
            整段下载没成功，继续边播；还是卡就
            <a href={props.url} target="_blank" rel="noreferrer" className="font-bold text-[var(--accent)]">
              打开原帖看
            </a>
            。
          </p>
        )}
      </div>
    );
  }

  if (playable || props.videoPosterUrl || playFailed) {
    const inner = (
      <>
        {poster && !imgError ? (
          <img
            src={poster}
            alt={`视频封面：${props.title}`}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setImgError(true)}
            className="max-h-64 w-full rounded-xl object-cover"
          />
        ) : (
          <span className="block aspect-video w-full rounded-xl bg-black" />
        )}
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-black/60 text-white">
            <Play className="ml-0.5 h-6 w-6" aria-hidden="true" />
          </span>
        </span>
      </>
    );
    return (
      <div className="mt-2">
        {playable && !playFailed ? (
          <button
            type="button"
            aria-label={`播放视频：${props.title}`}
            onClick={() => setPlaying(true)}
            className="relative block w-full overflow-hidden rounded-xl"
          >
            {inner}
          </button>
        ) : (
          <a
            href={props.url}
            target="_blank"
            rel="noreferrer"
            aria-label={`打开原帖看视频：${props.title}`}
            className="relative block w-full overflow-hidden rounded-xl"
          >
            {inner}
          </a>
        )}
        <p className="mt-1 text-xs text-[var(--dim)]">
          {playFailed ? "这条视频在这里播不了，点封面打开原帖看。" : playable ? "点播放：先边播，网速跟不上会自动整段下载后播。" : "视频封面，点开原帖看视频。"}
        </p>
      </div>
    );
  }

  return (
    <a
      href={props.url}
      target="_blank"
      rel="noreferrer"
      aria-label={`打开原文看图片：${props.title}`}
      className="mt-2 block overflow-hidden rounded-xl"
    >
      <img
        src={imageUrl}
        alt={props.title}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setImgError(true)}
        className="max-h-64 w-full rounded-xl object-cover"
      />
    </a>
  );
}

/* 紧凑行右侧小缩略图：点开原帖；视频带播放标记。加载失败自动隐藏。 */
function MediaThumb(props: MediaProps) {
  const [imgError, setImgError] = useState(false);
  const poster = props.videoPosterUrl || props.imageUrl || "";
  const hasVideo = Boolean(props.videoUrl || props.videoPosterUrl);
  if (!poster || imgError) return null;
  return (
    <a
      href={props.url}
      target="_blank"
      rel="noreferrer"
      aria-label={hasVideo ? `打开原帖看视频：${props.title}` : `打开原文看图片：${props.title}`}
      className="relative block h-14 w-14 shrink-0 overflow-hidden rounded-lg"
    >
      <img
        src={poster}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setImgError(true)}
        className="h-full w-full object-cover"
      />
      {hasVideo && (
        <span className="absolute inset-0 flex items-center justify-center bg-black/25 text-white">
          <Play className="h-5 w-5" aria-hidden="true" />
        </span>
      )}
    </a>
  );
}


function Markdownish({ text }: { text: string }) {
  return (
    <div className="text-sm leading-relaxed">
      {text.split("\n").map((line, i) => {
        const t = line.trim();
        if (!t) return <div key={i} className="h-2" />;
        if (t.startsWith("### ")) return <p key={i} className="mt-3 font-black">{t.slice(4)}</p>;
        if (t.startsWith("## ")) return <p key={i} className="mt-3 text-base font-black">{t.slice(3)}</p>;
        if (t.startsWith("# ")) return <p key={i} className="mt-3 text-base font-black">{t.slice(2)}</p>;
        if (t.startsWith("- ")) return <p key={i} className="mt-1 pl-4 -indent-3">• {t.slice(2)}</p>;
        return <p key={i} className="mt-1 break-words">{t}</p>;
      })}
    </div>
  );
}

/* 搜索结果旁的翻译：可选 20 种目标语言，默认语言在设置（小齿轮）里定，
   结果上方也能临时换，换了就记为新的默认。别的国家的人用时，
   第一次打开会按浏览器语言自动选默认（见 loadSettings）。 */
const TRANSLATE_LANGS = [
  { id: "zh", label: "中文（简体）" },
  { id: "zh-TW", label: "中文（繁體）" },
  { id: "en", label: "English" },
  { id: "ja", label: "日本語" },
  { id: "ko", label: "한국어" },
  { id: "fr", label: "Français" },
  { id: "de", label: "Deutsch" },
  { id: "es", label: "Español" },
  { id: "pt", label: "Português" },
  { id: "it", label: "Italiano" },
  { id: "ru", label: "Русский" },
  { id: "uk", label: "Українська" },
  { id: "ar", label: "العربية" },
  { id: "hi", label: "हिन्दी" },
  { id: "th", label: "ไทย" },
  { id: "vi", label: "Tiếng Việt" },
  { id: "id", label: "Bahasa Indonesia" },
  { id: "tr", label: "Türkçe" },
  { id: "nl", label: "Nederlands" },
  { id: "pl", label: "Polski" },
] as const;
type TranslateLang = (typeof TRANSLATE_LANGS)[number]["id"];

type Translation = { lang: TranslateLang; title: string; snippet: string };
const translationKey = (url: string, lang: TranslateLang) => `${url}|${lang}`;

/* 译文记在本机：刷新、切页签、重搜同一条都不用再等一次翻译 */
function loadTranslationCache(): Record<string, Translation> {
  try {
    const raw = localStorage.getItem("xpert-translations-v1");
    if (!raw) return {};
    const entries = JSON.parse(raw) as { key: string; lang: TranslateLang; title: string; snippet: string }[];
    const out: Record<string, Translation> = {};
    for (const e of entries) {
      if (e && typeof e.key === "string" && typeof e.title === "string") {
        out[e.key] = { lang: e.lang, title: e.title, snippet: e.snippet ?? "" };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveTranslationCache(cache: Record<string, Translation>) {
  try {
    const entries = Object.entries(cache)
      .slice(-200)
      .map(([key, t]) => ({ key, ...t }));
    localStorage.setItem("xpert-translations-v1", JSON.stringify(entries));
  } catch {
    // 记不住也不影响使用
  }
}

/* 上一次搜索结果也记在本机：刷新后结果还在，不用重搜 */
function loadLastSearch(): SearchData | null {
  try {
    const raw = localStorage.getItem("xpert-last-search-v1");
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SearchData;
    if (!parsed || typeof parsed.query !== "string" || !Array.isArray(parsed.results)) return null;
    // 旧版本存下的搜索没有 accounts 和图片/视频/热度字段，补默认值免得页面出错
    return {
      ...parsed,
      accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
      results: parsed.results.map((r) => ({
        ...r,
        imageUrl: r.imageUrl ?? "",
        videoUrl: r.videoUrl ?? "",
        videoPosterUrl: r.videoPosterUrl ?? "",
        heatScore: r.heatScore ?? 0,
        repeatCount: r.repeatCount ?? 1,
      })),
    };
  } catch {
    return null;
  }
}

/* ---------------- Xpert 小 logo（固定用放大镜） ---------------- */
function XpertLogo({ size = 24 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      aria-hidden="true"
      className="shrink-0"
    >
      <circle cx="21" cy="21" r="14" fill="none" stroke="#1d9bf0" strokeWidth="4.5" />
      <path d="M15.5 15.5 L26.5 26.5 M26.5 15.5 L15.5 26.5" stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" />
      <path d="M32 32 L42 42" stroke="#1d9bf0" strokeWidth="6" strokeLinecap="round" />
    </svg>
  );
}

/* ---------------- 设置（小齿轮） ----------------
   默认黑夜模式，可切白天；参数都记在本机，下次打开还是这样。 */
type XpertSettings = {
  theme: "dark" | "light";
  fontSize: "standard" | "large" | "xlarge";
  translateLang: TranslateLang;
  showSnippet: boolean;
  showChatBubble: boolean;
  filtersOpenByDefault: boolean;
};

const DEFAULT_SETTINGS: XpertSettings = {
  theme: "dark",
  fontSize: "standard",
  translateLang: "zh",
  showSnippet: true,
  showChatBubble: true,
  filtersOpenByDefault: false,
};

function loadSettings(): XpertSettings {
  try {
    const raw = localStorage.getItem("xpert-settings");
    if (!raw) {
      // 第一次打开：按浏览器语言选翻译默认语言，别的国家的人不用先去设置里找
      const nav = (navigator.language || "").toLowerCase();
      const match =
        TRANSLATE_LANGS.find((l) => l.id.toLowerCase() === nav) ??
        TRANSLATE_LANGS.find((l) => nav.startsWith(`${l.id.toLowerCase()}-`)) ??
        TRANSLATE_LANGS.find((l) => l.id.toLowerCase() === nav.split("-")[0]);
      return { ...DEFAULT_SETTINGS, translateLang: match?.id ?? DEFAULT_SETTINGS.translateLang };
    }
    const saved = { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<XpertSettings>) };
    // 旧版本存的语言若已不在列表里，退回中文免得下拉框对不上
    if (!TRANSLATE_LANGS.some((l) => l.id === saved.translateLang)) {
      saved.translateLang = DEFAULT_SETTINGS.translateLang;
    }
    return saved;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function SettingToggle({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold">{label}</p>
        <p className="text-xs text-[var(--dim)]">{hint}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={value}
        aria-label={label}
        onClick={() => onChange(!value)}
        className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
          value ? "bg-[var(--accent)]" : "bg-[var(--border)]"
        }`}
      >
        <span
          className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${
            value ? "left-[22px]" : "left-0.5"
          }`}
        />
      </button>
    </div>
  );
}

function SettingsPanel({
  settings,
  onChange,
  onClose,
}: {
  settings: XpertSettings;
  onChange: (s: XpertSettings) => void;
  onClose: () => void;
}) {
  const set = (patch: Partial<XpertSettings>) => onChange({ ...settings, ...patch });
  const segBtn = (active: boolean) =>
    `flex-1 rounded-xl px-3 py-1.5 text-sm font-bold ${
      active ? "bg-[var(--accent-soft)] text-[var(--accent)]" : "bg-[var(--bg)] text-[var(--dim)]"
    }`;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 sm:items-center" role="dialog" aria-modal="true" aria-label="设置">
      <div className="chat-panel max-h-[85dvh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-[var(--surface)] px-4 pb-safe pt-3 text-[var(--text)] shadow-2xl sm:rounded-2xl sm:pb-4">
        <div className="flex items-center gap-2">
          <Settings className="h-5 w-5 text-[var(--dim)]" aria-hidden="true" />
          <h2 className="flex-1 text-base font-black">设置</h2>
          <button
            type="button"
            aria-label="关闭设置"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--bg)] text-[var(--dim)]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <p className="mt-4 text-sm font-bold">外观模式</p>
        <div className="mt-1.5 flex gap-1.5" role="group" aria-label="外观模式">
          <button type="button" aria-pressed={settings.theme === "dark"} onClick={() => set({ theme: "dark" })} className={segBtn(settings.theme === "dark")}>
            黑夜模式
          </button>
          <button type="button" aria-pressed={settings.theme === "light"} onClick={() => set({ theme: "light" })} className={segBtn(settings.theme === "light")}>
            白天模式
          </button>
        </div>

        <p className="mt-4 text-sm font-bold">字体大小</p>
        <div className="mt-1.5 flex gap-1.5" role="group" aria-label="字体大小">
          <button type="button" aria-pressed={settings.fontSize === "standard"} onClick={() => set({ fontSize: "standard" })} className={segBtn(settings.fontSize === "standard")}>
            标准
          </button>
          <button type="button" aria-pressed={settings.fontSize === "large"} onClick={() => set({ fontSize: "large" })} className={segBtn(settings.fontSize === "large")}>
            大一点
          </button>
          <button type="button" aria-pressed={settings.fontSize === "xlarge"} onClick={() => set({ fontSize: "xlarge" })} className={segBtn(settings.fontSize === "xlarge")}>
            再大一点
          </button>
        </div>

        <div className="mt-3 flex items-center gap-3 py-2.5">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold">翻译默认语言</p>
            <p className="text-xs text-[var(--dim)]">点结果旁「翻译」时默认译成的语言，有 20 种可选</p>
          </div>
          <select
            aria-label="翻译默认语言"
            value={settings.translateLang}
            onChange={(e) => set({ translateLang: e.target.value as TranslateLang })}
            className="shrink-0 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-sm font-bold outline-none"
          >
            {TRANSLATE_LANGS.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </div>

        <div className="divide-y divide-[var(--border)]">
          <SettingToggle
            label="显示搜索结果摘要"
            hint="关掉后每条只显示标题，看得更快"
            value={settings.showSnippet}
            onChange={(v) => set({ showSnippet: v })}
          />
          <SettingToggle
            label="显示聊天小气泡"
            hint="半透明小气泡，点开打字跟 Muse 聊"
            value={settings.showChatBubble}
            onChange={(v) => set({ showChatBubble: v })}
          />
          <SettingToggle
            label="筛选面板默认展开"
            hint="搜完就打开筛选；关掉则先看结果"
            value={settings.filtersOpenByDefault}
            onChange={(v) => set({ filtersOpenByDefault: v })}
          />
        </div>
        <p className="py-2 text-xs text-[var(--dim)]">这些设置记在这台设备上，下次打开还是这样。</p>
      </div>
    </div>
  );
}

/* ---------------- 项目说明（小问号） ----------------
   项目的全部说明都放这里：是什么、怎么用、四个模块、数据来源边界、版本号。 */
const HELP_SECTIONS: { title: string; lines: string[] }[] = [
  {
    title: "Xpert 是什么",
    lines: [
      "界面里每个模块只留一句话说明，详细说明都在这个小问号里。",
      "Xpert 是搜集、整理、研究 X（推特）公开信息的工具：不用登录 X、不用 X 账号，就能搜 X 上在说什么，把有用的存下来，再进一步分析。",
      "信息来自 Muse 的公开网络搜索，能索引到 X 的公开帖子、帖子聚合页和相关报道——这不是 X 官方搜索。每条结果都标明类型：X原帖 / 帖子聚合 / 相关报道，不把报道冒充原帖。",
      "搜到多少取决于公开索引和话题热度：热门话题（如人工智能）一次能找到几百条，冷门话题会少一些。这和在 X 里直接搜的条数不会一样——X 官方搜索能看到全部帖子，这里是公开搜索索引到的公开帖子、聚合页和报道。搜索结果只展示搜到的标题、摘要和链接，不编造帖子内容。",
    ],
  },
  {
    title: "第一次用：跟 Muse 说话就能操作",
    lines: [
      "先打开 Muse 的语音聊天，然后直接跟 Muse 说话，就能让 Muse 帮你操作这个界面——比如说「帮我搜 AI 热门帖子」「把这条翻译成中文」「把有用的存起来」「帮我搜常聊人工智能的账号」。",
      "没法语音聊天时，点屏幕上的半透明小气泡，打字跟 Muse 聊也可以；小气泡可以拖到任意位置，位置会记在这台设备上。",
      "顶部滚动的信息栏会显示新搜集、已存条数等动态，点一下可暂停滚动，再点继续。",
    ],
  },
  {
    title: "信息搜索：主动搜 X 公开信息",
    lines: [
      "在顶部搜索框输入关键词、@账号或话题，点「搜索」。一次搜索会先把话题展开成英文名、缩写、子方向、相关公司/产品/人物和常用话题标签，中英文上百组不同角度一起搜（最新、热议、线程、爆款、聚合站、每个子方向和相关名称各搜一遍），合并去重后展示，结果先显示前 40 条、点一下再多显示 40 条。",
      "五个搜索选项：全部线索（帖子、聚合页、报道一起找）；账号动态（看某个 @账号最近发了什么）；热门话题；中文热点；搜X账号（输入兴趣关键词，如人工智能，搜出常聊这个话题的账号列表和主页，不用关注——账号旁可去主页看新帖、看最近动态、复制账号，或添加到关注账号列表）。",
      "搜X账号整理出的账号来自这批公开帖子和清单，不代表粉丝数或官方推荐；账号列表不会自动保存、不会自动关注。",
      "搜索结果本身不会自动存进「已存信息」，只记一条搜索历史，避免海量信息撑爆、不好管理。",
      "点搜索后会停留在搜索结果页，不会自动返回之前的页面（刷新也不会跳回去）；想回去时点上面的页签。",
      "图片和视频：结果有图片链接就显示缩略图（尤其是热门帖子），点图打开原帖，图片加载失败会自动隐藏，不留空框。数据库只存图片/视频链接，不存图片和视频文件本身。视频能拿到可直接播放的链接就内嵌在卡片里播放：先边看边播，网速跟不上卡住时会自动把短视频整段下载到本机内存再播、不卡顿；太长的视频保持边播。拿不到直接播放链接时显示视频封面图，点封面打开原帖看视频。",
      "热度标记：一条信息在公开搜索里反复出现、被多处转载，卡片上会标「热度 +分 · 多处出现×次数」，这是 Muse 感受到的间接热度，不是 X 官方的浏览量/转发数（不登录 X 拿不到官方数据）；热门话题和中文热点模式里热度高的排前面，筛选里也能选「最热的在前」。",
    ],
  },
  {
    title: "筛选、勾选、导入：只存关心且有用的",
    lines: [
      "结果出来后点「筛选缩小范围」，可以加必须包含的关键词、不要包含的关键词、时间范围（7天 / 1个月 / 3个月 / 1年）、类型等，一层层缩小范围；也可以带着限定词重新搜索，从更大范围找更窄的一批。",
      "每条结果前面有小勾选框，可以全选当前显示的。勾选后可以：导入已存信息（一次最多 20 条，可同时标重要、加标签）、分析勾选的（最多 15 条）、存为研究主题、复制链接、隐藏勾选的。单条也可以只导入这一条。",
      "每条结果右边有「翻译」：默认译成中文，也可选其他语言（共 20 种），译文显示在原文下方并记在本机，刷新后点「看译文」立刻显示。",
    ],
  },
  {
    title: "研究方向：先有方向，再去搜",
    lines: [
      "这里描述你现在研究的信息范围和方向，分两块：我的兴趣点，和添加关注（关注的 X 账号）。已关注的话题就是已录入的兴趣点，不再单独有一块关注话题，免得重复。",
      "离线搜集默认就是、也只会从你已经录入的兴趣点来收集信息：后台自动搜集和点「开始离线搜集」时，都只搜已录入、启用中、且在离线提炼搜集「再按兴趣点限定」那一行点「选择兴趣点」选中的兴趣点（离线搜集默认就是把当前兴趣点列表里所有的兴趣点都选上的模式，可以只选其中一部分，也可以一键全选，没选中的手动和后台都不搜，选择会存下来），按每个兴趣点的名称和搜索词（搜索词留空时用名称）去搜；没有录入兴趣点时不会搜集，暂停的兴趣点也不会搜，Muse 不会自己另想话题去搜。",
      "兴趣点：把你关心的事预先录进来（名称、搜索词、想了解什么、搜索方式）；录入兴趣点是单独一个模块，在最上面，一次录入一个兴趣点：填好名称、搜索词、想了解什么和搜索方式，点「录入兴趣点」按钮就录入这一个，录完可以接着再录下一个，想录多少个都可以。主界面不再列出兴趣点列表（免得占一大块空间）：「录入兴趣点」按钮右边是「兴趣点管理」按钮，按钮上带一个小数字，显示当前已录入的兴趣点有多少个，点它弹出兴趣点管理页面，列出已录入的兴趣点，每条显示兴趣点名字、搜索词、想了解什么，点这三个内容之一就能编辑已存的内容，每条最后有「删除这个兴趣点」按钮可删掉它（单个删除，没有多选删除）。录入模块下面是单独的「离线提炼搜集」模块：在那里设定参数、点「开始离线搜集」按钮开始搜集（这里的参数会用到选中的兴趣点上，每轮最多先搜 5 个选中的，其余后台按各自周期继续）。离线提炼搜集参数在下面模块设定、用到选中的兴趣点上：搜集周期（默认每 4 小时搜一轮，快捷选项是 2小时、4小时、8小时、12小时、24小时、72小时；只要在 72 小时以内，周期不在可选项里也可以在输入框里随便输，如 3 小时、10 小时都行，最长 72 小时上限不能再长；后台每小时检查、到了该兴趣点自己的周期才搜）；提炼条数上限（默认 50 条，快捷选项 5/10/20/50/100，手动输入可填 1 到 200 条、最多 200 条上限不能再多，你设定多少每轮最多留多少，候选少于上限全放进离线搜集箱，超过则提炼删掉质量不高的只留上限条数，不会把几千条全插进数据库；搜集箱里这个兴趣点的待确认满额时不会停更——新搜到的条目如果综合分比该兴趣点待确认里最低分的条目高，就换掉最低分的那条（被换掉的按待删除处理、同一链接不再重复推荐），让待确认里留下的始终是目前分数最高的那批；分数不高于最低分的就不进来）；发帖时间范围（默认最近一天，可选最近一小时、最近六小时、最近一天、最近一周、最近一个月，或点「起始时间」设定一个起始时间、只收从起始时间到现在发的；发帖时间按原帖 ID 和搜索时间标记判断，看不出时间的在限定范围内不收）；账号范围（「只从已关注账号获取」那一行最右边是开关和一个叫「选择账号」的按钮：开关关着从全部信息里搜，「选择账号」按钮置灰不可用；开关打开按钮才可用，点进去在账号选择界面里选要提取内容的几个已关注账号，默认全部选中，界面里还有「一键全选」按钮点一下就全选，只收勾选账号自己发布的内容）；再按兴趣点限定：这一行最右边是「选择兴趣点」按钮，点它在下方弹出兴趣点列表，列表里是已添加的兴趣点，每一个都是可选项，可多选；离线搜集默认就是把当前兴趣点列表里所有的兴趣点都选上的模式，也可以只选其中一部分，列表里有「一键全选」按钮，点一下就把全部兴趣点选上，选完点列表下面的「确定」，列表就收起来。选中的就是用来搜集信息的兴趣点，选了哪些就只收这些兴趣点搜集到的内容，没选中的手动和后台都不搜；一个都不选时不能开始搜集，先至少选一个。提炼综合分满分 100 = 契合 40 + 新鲜有用 20 + 感受到的热度 40：光契合、没什么人关注的信息意义不大，所以契合只给 40，剩下的权重让给热度——热度是这条在公开搜索里反复出现、被多处转载的间接热度，不是 X 官方浏览/转发数；感受不到热度就只按契合和新鲜有用算，不硬加。你下线休息时，Muse 在后台按每个兴趣点设定的搜集周期（默认每 4 小时一次）和参数慢慢搜提炼，提炼后存进离线搜集箱并写明理由和综合分，你回来就能看到；不想等周期，点离线提炼搜集模块里的「开始离线搜集」按钮马上搜一轮提炼。",
      "离线搜集箱里的新结果可以收藏进已存信息、忽略、分析，或存为研究主题。",
      "添加关注：输入账号点「关注这个账号」就加进来；主界面不列已关注账号列表（免得占一大块空间），「关注这个账号」右边是同色的「管理X账号」按钮，按钮上带一个小数字显示已关注多少个账号，点它弹出已关注账号列表，一个账号一行、关注多少个就有多少行，每行后面有一个删除的垃圾桶小图标，点小图标这个关注账号就被删掉；每行也可一键搜最新动态、开关新帖自动入库，列表上方也可点「立即检查关注账号新帖」马上查一轮。这里只关注账号，不关注话题——话题就是上面录入的兴趣点。这里的「关注」只是记在 Xpert 的列表里方便重搜，不是在推特上关注对方。管理弹窗里每个关注账号后面有一个「新帖自动入库」开关，默认打开：开着时，你离线休息 Muse 也会约每 4 小时轮流检查这些账号，用公开搜索找到该账号没存过的新原帖链接（包括报道、聚合页里引用的原帖链接），就自动存进「已存信息」（来源标为「Muse 关注账号新帖自动存入」、直接已确认，不用逐条确认；每账号每轮最多 5 条，首次检查先存最近几条并记下旧帖不灌入，已存过或你删过的不重复存）。不想某个账号自动存，就在管理弹窗里关掉它后面的开关，之后只在你手动点「搜最新动态」时看。公开搜索索引到的原帖才会自动存，刚发的帖子可能要等被索引到才找得到。",
      "页尾有搜索历史，可以查看、重搜、删除或清空。",
    ],
  },
  {
    title: "已存信息：统一管理，按你的方式看",
    lines: [
      "你筛选勾选后存进来的、Muse 离线提炼后留下的、手动粘贴链接加入的，都统一放在这里管理，不用你直接操作任何数据库。",
      "可以按来源、类型、状态（待看 / 重要 / 已研究）、时间、标签筛选，按最新 / 最早 / 重要优先等排序，按日期 / 账号 / 来源分组，详细或紧凑显示；常用看法可保存为「我的视图」，下次一键按你的方式看，也可以跟 Muse 聊天让它调出想看的信息。",
      "每条可加标签、备注、改状态；也可以手动粘贴 X 链接加入一条。",
      "分数显示：推荐给你的帖子（「AI推荐给我的」待确认条目，以及离线搜集/已存信息里有分数的条目）卡片上会显眼显示它当前的分数（0-100 的综合分），有分数构成时顺带显示契合/有用/热度分项；没有分数的条目不显示。卡片上有图片就显示缩略图，有可播放的视频链接就内嵌播放（边播，网速跟不上自动整段下载后播），只有封面图就点封面打开原帖。",
      "每条信息都有两个关键字段：来源（是你手动搜索后存入的，还是 Muse 存入的，包括你离线时按兴趣点精选推荐的）和确认状态。确认状态有三种：已确认、待确认、删除。你自己添加的默认已确认；AI 精选的信息先存进来标为待确认（兴趣点离线搜集的条数由每个兴趣点设定的提炼条数上限管，Muse 聊天直接存入的待确认最多 20 条，都不重复），你上线时会提醒、每天也会定点提醒一次，你确认后认可的留下（已确认），不认可的设为删除。标不认可只是进垃圾桶（先隐藏），每天早上自动清空真正删掉，也可以点「已存信息」上面的「清空垃圾桶」按钮马上清（按钮带待删除条数，清之前会确认，清掉后不能恢复）；清理前可在「AI推荐给我的」里恢复。点上面的「AI推荐给我的」就能专门管理 Muse 自动存入的信息：待确认列表可批量操作——点「勾选批量处理」后每条可勾选、可全选看到的，勾好后点「批量不认可」一次把选中的都标为不认可进垃圾桶，或点「批量确认留下」一次确认选中的都留下，操作后会显示处理了几条；也可以点「全部认可，留下」一次全留。导出文档里也带来源、确认状态和插入时间。",
      "导出：可选当前看到的 / 全部 / 勾选的，导出为 Excel、Word、PDF、Markdown、CSV 或纯文本，也可以复制为文本。不导出数据库格式，有 Excel 就够了。",
    ],
  },
  {
    title: "信息发掘：对已存信息做深加工",
    lines: [
      "「提取精炼一批信息」：按重要 / 新搜集 / 还没看的 / 全部选一批已存信息，让 Muse 进一步提取、精炼、分析，结果可存为研究主题。",
      "研究主题：建一个主题，把相关已存条目挂进来，生成中文研究简报——要点、不同说法、出处链接。简报只依据已存条目并标注出处，信息不足会明说；简报可编辑保存。",
    ],
  },
  {
    title: "已存的信息以后怎么用",
    lines: [
      "已存进来的这些信息以后怎么用，我们会在这个项目里慢慢定，之后也可能会再增加一些功能进来。",
      "现在就可以用这些信息，方式是跟 Muse 沟通：想怎么用就怎么用，比较灵活。只要语音跟 Muse 聊天，就能实现这些功能——比如让 Muse 把已存信息调出来、整理、分析，或按你的要求导出成文档。",
      "你也可以自己添加功能：跟 Muse 沟通，让 Muse 知道你需要增加什么样的功能，Muse 就会把这个功能添加到这个项目里去。",
    ],
  },
  {
    title: "设置（小齿轮）",
    lines: [
      "点标题行的小齿轮可调：黑夜 / 白天模式（按 X App 配色）、字体大小、翻译默认语言（20 种，第一次打开按浏览器语言自动选）、是否显示搜索结果摘要、是否显示聊天小气泡、筛选面板是否默认展开。",
      "这些设置记在这台设备上，下次打开还是这样。",
    ],
  },
  {
    title: "边界说明",
    lines: [
      "不登录 X、不发帖、不点赞关注、不抓取需要登录才能看的内容；只通过公开搜索和你手动粘贴的链接获取信息。",
      "离线搜集和翻译、分析都由 Muse 完成；提炼不贴合的信息不会硬塞进已存信息，宁缺毋滥。",
      "图片和视频只存链接、不存文件：链接来自公开搜索结果和结果页面的公开封面标签，拿不到就不显示，不编造；热度分是公开搜索里反复出现、被多处转载的间接热度，不是 X 官方数据。",
    ],
  },
];

function HelpPanel({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 sm:items-center" role="dialog" aria-modal="true" aria-label="Xpert 项目说明">
      <div className="chat-panel max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-[var(--surface)] px-4 pb-safe pt-3 text-[var(--text)] shadow-2xl sm:rounded-2xl sm:pb-4">
        <div className="flex items-center gap-2">
          <CircleHelp className="h-5 w-5 text-[var(--dim)]" aria-hidden="true" />
          <h2 className="flex-1 text-base font-black">Xpert 项目说明</h2>
          <span className="mono rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[13px] font-black text-[var(--accent)]">
            {APP_VERSION}
          </span>
          <button
            type="button"
            aria-label="关闭项目说明"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--bg)] text-[var(--dim)]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        <p className="mt-1.5 text-[13px] leading-snug text-[var(--dim)]">
          X 上在说什么，一搜便知。当前版本 {APP_VERSION}，以后每升一个版本加 0.1。
        </p>
        {HELP_SECTIONS.map((section) => (
          <section key={section.title} className="mt-4">
            <h3 className="text-sm font-black">{section.title}</h3>
            {section.lines.map((line) => (
              <p key={line} className="mt-1.5 text-[13px] leading-relaxed text-[var(--text)]">
                {line}
              </p>
            ))}
          </section>
        ))}
        <p className="mt-5 border-t border-[var(--border)] pt-3 text-center text-xs text-[var(--dim)]">
          Xpert {APP_VERSION} · 不用登录 X，搜集、整理、研究 X 公开信息
        </p>
      </div>
    </div>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const [settings, setSettings] = useState<XpertSettings>(loadSettings);
  const [showSettings, setShowSettings] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  useEffect(() => {
    try {
      localStorage.setItem("xpert-settings", JSON.stringify(settings));
    } catch {
      // 记不住也不影响使用
    }
    document.documentElement.style.fontSize =
      settings.fontSize === "large" ? "18px" : settings.fontSize === "xlarge" ? "20px" : "16px";
  }, [settings]);
  // 记住当前页签：点了搜索就停留在搜索结果页，就算页面被刷新/重开，
  // 也回到搜索结果，不自动返回到四个标签页的页面；回去点上面的页签。
  const [tab, setTabState] = useState<Tab>(() => {
    try {
      const saved = localStorage.getItem("xpert-tab-v1");
      if (saved === "interests" || saved === "search" || saved === "library" || saved === "research")
        return saved;
    } catch {
      // 读不到就用默认页
    }
    return "interests";
  });
  const setTab = (next: Tab) => {
    setTabState(next);
    try {
      localStorage.setItem("xpert-tab-v1", next);
    } catch {
      // 记不住也不影响这次切换
    }
  };
  const [tickerPaused, setTickerPaused] = useState(false);
  // 第一次使用时在信息滚动栏一带说明：先开 Muse 语音聊天，说话就能让 Muse 操作界面
  const [showVoiceHint, setShowVoiceHint] = useState(() => {
    try {
      return localStorage.getItem("xpert-voice-hint-seen") !== "1";
    } catch {
      return true;
    }
  });
  const dismissVoiceHint = () => {
    setShowVoiceHint(false);
    try {
      localStorage.setItem("xpert-voice-hint-seen", "1");
    } catch {
      // 记不住也不影响使用
    }
  };
  const [notice, setNotice] = useState("");
  const [restoredSearch] = useState<SearchData | null>(loadLastSearch);
  const [query, setQuery] = useState(restoredSearch?.query ?? "");
  const [mode, setMode] = useState<Mode>(restoredSearch?.mode ?? "all");
  const [queryError, setQueryError] = useState("");
  const [searchData, setSearchData] = useState<SearchData | null>(restoredSearch);
  useEffect(() => {
    try {
      if (searchData) {
        const raw = JSON.stringify(searchData);
        if (raw.length < 600_000) localStorage.setItem("xpert-last-search-v1", raw);
      }
    } catch {
      // 记不住也不影响使用
    }
  }, [searchData]);
  const [libConfig, setLibConfig] = useState<LibConfig>(DEFAULT_LIB_CONFIG);

  const state = useQuery({ queryKey: ["state"], queryFn: () => api.getState({}) });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["state"] });

  // 只认最后一次搜索的结果：先点的那次如果回来得慢（比如那一轮服务没返回、
  // 结果是 0 个），不能把后面搜到的几百个账号覆盖掉。
  const searchSeqRef = useRef(0);
  const search = useMutation({
    mutationFn: (args: { query: string; mode: Mode; watchId?: number; seq: number }) =>
      api.searchX({ query: args.query, mode: args.mode, watchId: args.watchId }),
    onSuccess: (data, variables) => {
      if (variables.seq !== searchSeqRef.current) return;
      setSearchData(data);
      setNotice(
        data.mode === "accounts"
          ? data.accounts.length
            ? `根据「${data.query}」找到 ${data.accounts.length} 个账号，点「去主页看新帖」就能去看，不用关注。`
            : data.message
          : data.results.length
            ? `搜到 ${data.results.length} 条公开信息。`
            : data.message,
      );
    },
    onError: (_error, variables) => {
      if (variables.seq !== searchSeqRef.current) return;
      setNotice("这次搜索没成功，搜索服务没返回结果。稍等一下再点一次搜索。");
    },
    onSettled: invalidate,
  });

  const runSearch = (q: string, m: Mode, watchId?: number) => {
    const trimmed = q.trim();
    if (!trimmed) {
      setQueryError(
        m === "accounts"
          ? "先输入兴趣关键词，如人工智能、机器人，再点「搜X账号」。"
          : "先输入要搜的关键词、@账号或话题。",
      );
      return;
    }
    setQueryError("");
    setQuery(trimmed);
    setMode(m);
    setTab("search");
    searchSeqRef.current += 1;
    search.mutate({ query: trimmed, mode: m, watchId, seq: searchSeqRef.current });
  };

  const onSubmitSearch = (e: FormEvent) => {
    e.preventDefault();
    runSearch(query, mode);
  };

  // 从搜索结果返回上一层（信息搜索首页）：清掉这批结果，
  // 本机记着的上一批也一并清掉，刷新不会又跳回结果页。
  // 搜索框里的词留着，方便改一改再搜。
  const backToSearchHome = () => {
    setSearchData(null);
    setTab("search");
    setNotice("已返回信息搜索，可以换个关键词再搜，或点下面的试试。");
    try {
      localStorage.removeItem("xpert-last-search-v1");
    } catch {
      // 清不掉也不影响这次返回
    }
  };

  const searchInputRef = useRef<HTMLInputElement>(null);
  // 「根据兴趣找账号」入口：点下必须立刻有反应——切到信息搜索页并选中该模式；
  // 搜索框里已经有词就直接按这个词找账号（不用再点一次「找账号」），
  // 框里没词就把光标放进搜索框并提示输入。
  const openAccountsMode = () => {
    setMode("accounts");
    setTab("search");
    setQueryError("");
    if (query.trim()) {
      runSearch(query, "accounts");
      return;
    }
    setNotice("已切换到「搜X账号」：在上面输入兴趣关键词（如人工智能），再点「搜X账号」。");
    window.setTimeout(() => searchInputRef.current?.focus(), 50);
  };

  const saveResult = useMutation({
    mutationFn: (r: SearchResult) =>
      api.saveItem({
        title: r.title,
        url: r.url,
        source: r.source,
        snippet: r.snippet,
        kind: r.kind,
        handle: r.handle,
        originQuery: searchData?.query ?? "",
        publishedLabel: r.publishedLabel,
        imageUrl: r.imageUrl ?? "",
        videoUrl: r.videoUrl ?? "",
        videoPosterUrl: r.videoPosterUrl ?? "",
        heatScore: r.heatScore ?? 0,
      }),
    onSuccess: (res) => setNotice(res.alreadySaved ? "这条已经存好了，在「已存信息」里。" : "已存到「已存信息」。"),
    onError: () => setNotice("收藏失败，请再试一次。"),
    onSettled: invalidate,
  });


  const addInterestFromSearch = useMutation({
    mutationFn: (q: string) =>
      api.addInterest({
        title: q,
        keywords: q,
        note: "",
        mode: mode === "accounts" ? "all" : mode,
      }),
    onSuccess: (res, q) =>
      setNotice(
        res.alreadyExists
          ? `「${q}」已经是兴趣点了，Muse 会在后台按它设定的参数搜集提炼。`
          : `已把「${q}」录为兴趣点（默认提炼上限 50 条、只收最近一天发的、全部信息，可在「研究方向」页改）。你下线休息时 Muse 会大范围搜、提炼后存进离线搜集箱。`,
      ),
    onError: () => setNotice("录入兴趣点失败，请再试一次。"),
    onSettled: invalidate,
  });

  const data = state.data;
  const savedUrls = useMemo(() => new Set((data?.items ?? []).map((i) => i.url)), [data]);

  // 最上面一行是动态信息栏：轮流显示当前真实状态，点一下换下一条
  const tickerMessages = useMemo(() => {
    const msgs = ["不用登录 X · 筛选勾选后才存进「已存信息」"];
    if (showVoiceHint)
      msgs.unshift(
        "第一次用？先打开 Muse 语音聊天，直接跟 Muse 说话，就能让 Muse 帮你操作这个界面",
      );
    if (searchData) msgs.push(`刚搜「${searchData.query}」共 ${searchData.results.length} 条，勾选有用的再导入`);
    const pendingAi = data
      ? data.hits.length + data.items.filter((i) => i.insertedBy === "muse" && i.confirmStatus === "pending").length
      : 0;
    if (pendingAi > 0)
      msgs.unshift(
        `提醒：AI刚自动存入 ${pendingAi} 条推荐信息，待你查看确认是不是留在已存信息里`,
      );
    if (data && data.interests.length > 0)
      msgs.push(`Muse 在后台慢慢搜 ${data.interests.length} 个兴趣点，按各自设定的搜集周期（默认每 4 小时一轮）`);
    if (data && data.items.length + data.hits.length > 0)
      msgs.push(`「已存信息」里有 ${data.items.length + data.hits.length} 条，可导出 Excel、Word、PDF`);
    if (data && data.watchlist.length > 0)
      msgs.push(`关注了 ${data.watchlist.length} 个账号，在「研究方向」一键重搜`);
    if (data && data.topics.length > 0) msgs.push(`「信息发掘」里有 ${data.topics.length} 个研究主题`);
    const last = data?.history[0];
    if (last) msgs.push(`上次搜了「${last.query}」，在「信息搜索」里可重搜`);
    return msgs;
  }, [data, searchData, showVoiceHint]);
  // 跑马灯：所有信息拼成一条慢慢滚，约每 10 秒滚过一条的长度；点一下暂停/继续
  const tickerJoined = tickerMessages.join("　·　") + "　·　";
  const tickerDuration = Math.max(20, tickerJoined.length * 0.45);

  const tabs: { id: Tab; label: string; count?: number }[] = [
    { id: "interests", label: "研究方向", count: data?.hits.length },
    { id: "search", label: "信息搜索" },
    {
      id: "library",
      label: "已存信息",
      count: data ? data.items.length + data.hits.length : undefined,
    },
    { id: "research", label: "信息发掘", count: data?.topics.length },
  ];

  // AI 自动存入、待用户查看确认的：离线搜集箱里的推荐 + Muse 直接存入
  // 已存信息但用户还没确认留下的。提醒条把两类一起数。
  const pendingAiEntries = data
    ? [
        ...data.hits.map((h) => h.insertedAt),
        ...data.items
          .filter((i) => i.insertedBy === "muse" && !i.userConfirmed)
          .map((i) => i.insertedAt),
      ]
    : [];
  const pendingAiCount = pendingAiEntries.length;
  const pendingAiLatest = pendingAiEntries.reduce(
    (latest, t) => (t > latest ? t : latest),
    "",
  );

  return (
    <div data-theme={settings.theme} className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor={settings.theme === "light" ? "#ffffff" : "#0a0a0a"} />

      {/* 搜索区 */}
      <header className="border-b border-[var(--border)] bg-[var(--header-bg)] px-3 pb-2.5 pt-safe text-[var(--header-text)] sm:px-4 sm:pb-3">
        <div className="mx-auto max-w-3xl">
          <div className="flex items-center gap-2 pt-1.5 sm:pt-2.5">
            <button
              type="button"
              aria-label={`信息栏：${tickerMessages.join("；")}。点一下${tickerPaused ? "继续滚动" : "暂停滚动"}`}
              onClick={() => setTickerPaused((v) => !v)}
              className="flex min-w-0 flex-1 items-center text-left text-[13px] font-medium text-[var(--header-dim)] sm:text-sm"
            >
              <XpertLogo size={34} />
              <span className="ml-1.5 shrink-0 text-lg font-black tracking-tight text-[var(--header-text)] sm:text-xl">Xpert</span>
              <span className="info-ticker-mask ml-2 min-w-0 flex-1 overflow-hidden">
                <span
                  className="info-ticker-track flex w-max whitespace-nowrap"
                  style={{
                    animationDuration: `${tickerDuration}s`,
                    animationPlayState: tickerPaused ? "paused" : "running",
                  }}
                >
                  <span>{tickerJoined}</span>
                  <span aria-hidden="true">{tickerJoined}</span>
                </span>
              </span>
            </button>
          </div>
          {/* 标题行右边：小齿轮左移一个位置，它右边放小问号（项目说明+版本号）；
              上面整行都给信息栏，能多显示一点 */}
          <div className="-mt-1 flex items-center justify-between gap-2 sm:-mt-1.5">
            <h1 className="mt-0 whitespace-nowrap text-[17px] font-black leading-[1.15] tracking-tight sm:text-[19px]">
              X 上在说什么，一搜便知
            </h1>
            <div className="flex shrink-0 items-center">
              <button
                type="button"
                aria-label="打开设置"
                onClick={() => setShowSettings(true)}
                className="flex h-7 min-h-0 w-8 items-center justify-center text-[var(--header-pill-text)]"
              >
                <Settings className="h-5 w-5" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={`打开项目说明，当前版本 ${APP_VERSION}`}
                onClick={() => setShowHelp(true)}
                className="flex h-7 min-h-0 w-8 items-center justify-center text-[var(--header-pill-text)]"
              >
                <CircleHelp className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
          </div>
          <form onSubmit={onSubmitSearch} className="mt-0.5 sm:mt-1">
            <div className="flex items-center gap-1.5 rounded-xl bg-[var(--search-bg)] p-0.5 pl-3">
              <input
                {...FIELDS.searchX.query}
                ref={searchInputRef}
                aria-label={
                  mode === "accounts"
                    ? "搜X账号：输入兴趣关键词，如人工智能"
                    : "搜索 X 公开信息：输入关键词、@账号或话题"
                }
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={
                  mode === "accounts"
                    ? "输入兴趣关键词，如人工智能、机器人"
                    : "关键词、@账号 或话题，如 AI、@OpenAI"
                }
                className="no-focus-ring compact-search-input min-w-0 flex-1 bg-transparent text-[15px] text-[var(--search-text)] outline-none placeholder:text-zinc-400"
              />
              {query && (
                <button
                  type="button"
                  aria-label="清空搜索框"
                  onClick={() => setQuery("")}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-zinc-500"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              )}
              <button
                type="submit"
                disabled={search.isPending}
                className="compact-search-btn shrink-0 rounded-full bg-[#1d9bf0] px-3 py-1.5 text-sm font-bold text-white disabled:opacity-60"
              >
                {search.isPending ? "搜索中…" : mode === "accounts" ? "搜X账号" : "搜索"}
              </button>
            </div>
            {queryError && (
              <p role="alert" className="mt-2 text-sm text-amber-300">
                {queryError}
              </p>
            )}
          </form>
          <div className="mt-1.5" role="group" aria-label="搜索模式">
            {/* 五个选项一排：全部线索 / 账号动态 / 热门话题 / 中文热点 / 搜X账号 */}
            <div className="grid grid-cols-5 gap-1.5">
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={mode === m.id}
                  aria-label={
                    m.id === "accounts"
                      ? "搜X账号：根据兴趣搜出常聊这个话题的账号，不用关注"
                      : undefined
                  }
                  onClick={() => (m.id === "accounts" ? openAccountsMode() : setMode(m.id))}
                  className={`compact-btn whitespace-nowrap rounded-full px-0.5 py-1 text-center text-xs font-semibold sm:text-sm ${
                    mode === m.id
                      ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "bg-[var(--header-pill-bg)] text-[var(--header-pill-text)]"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
          {showVoiceHint && (
            <div className="mt-2.5 rounded-xl bg-[var(--header-pill-bg)] px-3 py-2.5 text-[13px] leading-relaxed text-[var(--header-pill-text)] sm:text-sm">
              <p>
                <span className="font-black">第一次用 Xpert？</span>
                打开 Muse 语音聊天，直接说话就能操作；详细说明点小问号。
              </p>
              <button
                type="button"
                onClick={dismissVoiceHint}
                className="compact-btn mt-2 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-[13px] font-bold text-white"
              >
                知道了
              </button>
            </div>
          )}
        </div>
      </header>

      {/* 页签 */}
      <nav aria-label="Xpert 功能页签" className="sticky top-0 z-20 border-b border-[var(--border)] bg-[var(--surface)]">
        <div className="mx-auto flex max-w-3xl">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`relative flex-1 px-1 py-2 text-[15px] font-bold sm:py-3 sm:text-base ${
                tab === t.id ? "text-[var(--text)]" : "text-[var(--dim)]"
              }`}
            >
              {t.label}
              {typeof t.count === "number" && t.count > 0 && (
                <span className="mono ml-1 text-sm font-semibold text-[var(--accent)]">{t.count}</span>
              )}
              {tab === t.id && <span className="absolute inset-x-6 bottom-0 h-1 rounded-full bg-[var(--accent)]" />}
            </button>
          ))}
        </div>
      </nav>

      <main className="mx-auto max-w-3xl px-3 pb-16 sm:px-4">
        {data && pendingAiCount > 0 && !(tab === "library" && libConfig.source === "claude") && (
          <div
            role="alert"
            className="mt-2.5 flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--accent)] bg-[var(--surface)] px-3 py-2.5 shadow-sm"
          >
            <Sparkles className="h-5 w-5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
            <p className="min-w-0 flex-1 text-[13px] leading-snug">
              <span className="font-black">
                AI刚自动存入 {pendingAiCount} 条推荐信息，待你查看确认。
              </span>{" "}
              最近一条插入于 {fmtInsertedAt(pendingAiLatest)}
              ，认可点留下、不认可设为删除；详细说明点小问号。
            </p>
            <button
              type="button"
              onClick={() => {
                setLibConfig({ ...DEFAULT_LIB_CONFIG, source: "claude", pendingOnly: true });
                setTab("library");
              }}
              className="shrink-0 rounded-full bg-[var(--accent)] px-3.5 py-1.5 text-[13px] font-bold compact-btn text-white"
            >
              去查看确认（{pendingAiCount}）
            </button>
          </div>
        )}
        {notice && (
          <p role="status" className="mt-2 rounded-xl bg-[var(--surface)] px-3 py-2 text-[13px] font-medium shadow-sm">
            {notice}
          </p>
        )}

        {state.isPending && <p className="py-10 text-center text-[var(--dim)]">正在打开你的收藏与研究…</p>}
        {state.error && (
          <div className="py-10 text-center">
            <p className="text-[var(--dim)]">本地数据没打开成功。</p>
            <button
              type="button"
              onClick={() => state.refetch()}
              className="mt-3 rounded-full bg-[var(--accent)] px-5 py-2 font-bold text-white"
            >
              重新打开
            </button>
          </div>
        )}

        {data && tab === "search" && (
          <SearchTab
            data={data}
            searchData={searchData}
            searching={search.isPending}
            searchingMode={mode}
            savedUrls={savedUrls}
            onSearch={runSearch}
            onSave={(r) => saveResult.mutate(r)}
            saving={saveResult.isPending}
            onAddInterest={(q) => addInterestFromSearch.mutate(q)}
            onBackToSearchHome={backToSearchHome}
            onGoInterests={() => setTab("interests")}
            onNotice={setNotice}
            invalidate={invalidate}
            onGoResearch={() => setTab("research")}
            onGoLibrary={() => setTab("library")}
            showSnippet={settings.showSnippet}
            filtersOpenByDefault={settings.filtersOpenByDefault}
            translateLang={settings.translateLang}
            onTranslateLangChange={(lang) => setSettings((prev) => ({ ...prev, translateLang: lang }))}
          />
        )}
        {data && tab === "interests" && (
          <InterestsTab data={data} onNotice={setNotice} invalidate={invalidate} onSearch={runSearch} />
        )}
        {data && tab === "library" && (
          <InfoLibraryTab
            data={data}
            config={libConfig}
            setConfig={setLibConfig}
            onNotice={setNotice}
            invalidate={invalidate}
            onGoResearch={() => setTab("research")}
            onGoSearch={() => setTab("search")}
          />
        )}
        {data && tab === "research" && (
          <ResearchTab data={data} onNotice={setNotice} invalidate={invalidate} onGoSearch={() => setTab("search")} />
        )}
      </main>
      {settings.showChatBubble && (
        <ChatBubble
          context={
          searchData
            ? `用户刚搜索了「${searchData.query}」，共 ${searchData.results.length} 条。前几条是：\n${searchData.results
                .slice(0, 8)
                .map(
                  (r, i) =>
                    `[${i + 1}] ${r.handle ? `@${r.handle} ` : ""}${r.title}\n${r.snippet.slice(0, 300)}`,
                )
                .join("\n\n")}`
            : `用户在「${tabs.find((t) => t.id === tab)?.label ?? ""}」页，还没有搜索结果。已存信息 ${data ? data.items.length + data.hits.length : 0} 条，兴趣点 ${data?.interests.length ?? 0} 个。`
          }
        />
      )}
      {showSettings && (
        <SettingsPanel settings={settings} onChange={setSettings} onClose={() => setShowSettings(false)} />
      )}
      {showHelp && <HelpPanel onClose={() => setShowHelp(false)} />}
    </div>
  );
}

/* ---------------- 聊天小气泡 ----------------
   右下角小气泡，点开后窗口贴着手机下边缘弹出，占屏幕高度五分之二，可收回。
   给没法语音聊天的账号用：在 Xpert 里打字跟 Muse 聊。 */
function ChatBubble({ context }: { context: string }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<{ role: "user" | "assistant"; content: string }[]>([]);
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  // 小气泡半透明浮动，可拖到任意位置；位置记在本机，下次还在那儿
  const [bubblePos, setBubblePos] = useState<{ x: number; y: number } | null>(() => {
    try {
      const raw = localStorage.getItem("xpert-chat-bubble-pos");
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
      return typeof parsed.x === "number" && typeof parsed.y === "number"
        ? { x: parsed.x, y: parsed.y }
        : null;
    } catch {
      return null;
    }
  });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [popping, setPopping] = useState(false);
  const suppressClickRef = useRef(false);

  const chat = useMutation({
    mutationFn: (msgs: { role: "user" | "assistant"; content: string }[]) =>
      api.chatWithMuse({ messages: msgs.slice(-30), context }),
    onSuccess: (res) => {
      if (res.ok && res.reply) {
        setMessages((prev) => [...prev, { role: "assistant", content: res.reply }]);
        setError("");
      } else {
        setError(res.message || "这条没发成功，请再发一次。");
      }
    },
    onError: () => setError("这条没发成功，请再发一次。"),
  });

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, open, chat.isPending]);

  const send = (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || chat.isPending) return;
    const next = [...messages, { role: "user" as const, content: text }];
    setMessages(next);
    setInput("");
    setError("");
    chat.mutate(next);
  };

  if (!open) {
    return (
      <button
        type="button"
        aria-label="打开聊天小窗口，和 Muse 打字聊天（可拖动小气泡到任意位置）"
        onClick={() => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false;
            return;
          }
          setOpen(true);
        }}
        onPointerDown={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          dragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            origX: rect.left,
            origY: rect.top,
            moved: false,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const drag = dragRef.current;
          if (!drag) return;
          const dx = e.clientX - drag.startX;
          const dy = e.clientY - drag.startY;
          if (!drag.moved && Math.hypot(dx, dy) < 6) return;
          if (!drag.moved) setDragging(true);
          drag.moved = true;
          const w = e.currentTarget.offsetWidth;
          const h = e.currentTarget.offsetHeight;
          setBubblePos({
            x: Math.min(Math.max(8, drag.origX + dx), window.innerWidth - w - 8),
            y: Math.min(Math.max(8, drag.origY + dy), window.innerHeight - h - 8),
          });
        }}
        onPointerUp={() => {
          const drag = dragRef.current;
          dragRef.current = null;
          setDragging(false);
          if (drag?.moved) {
            setPopping(true);
            window.setTimeout(() => setPopping(false), 500);
            suppressClickRef.current = true;
            setBubblePos((pos) => {
              try {
                if (pos) localStorage.setItem("xpert-chat-bubble-pos", JSON.stringify(pos));
              } catch {
                // 记不住位置也不影响使用
              }
              return pos;
            });
          }
        }}
        onPointerCancel={() => {
          dragRef.current = null;
          setDragging(false);
        }}
        style={bubblePos ? { left: bubblePos.x, top: bubblePos.y } : undefined}
        className={`soap-bubble fixed z-40 flex h-12 w-12 touch-none select-none items-center justify-center text-zinc-700/70 ${
          dragging ? "soap-bubble-dragging" : popping ? "soap-bubble-pop" : ""
        } ${bubblePos ? "" : "bottom-safe-offset-4 right-4"}`}
      >
        <Ellipsis className="h-6 w-6" aria-hidden="true" />
      </button>
    );
  }

  return (
    <section
      aria-label="和 Muse 聊天的小窗口"
      className="chat-panel fixed inset-x-0 bottom-0 z-40 flex h-[40dvh] min-h-[280px] flex-col rounded-t-2xl border-t border-[var(--border)] bg-[var(--surface)] shadow-2xl sm:left-auto sm:right-4 sm:w-[400px] sm:rounded-t-2xl"
    >
      <div className="flex items-center gap-2 border-b border-[var(--border)] px-3.5 py-2">
        <MessageCircle className="h-4.5 w-4.5 text-[var(--accent)]" aria-hidden="true" />
        <p className="flex-1 text-sm font-black">和 Muse 聊天</p>
        <button
          type="button"
          aria-label="收回聊天小窗口"
          onClick={() => setOpen(false)}
          className="flex items-center gap-0.5 rounded-lg bg-[var(--bg)] px-2.5 py-1 text-xs font-bold text-[var(--dim)]"
        >
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
          收回
        </button>
      </div>
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-3.5 py-2.5">
        {messages.length === 0 && (
          <p className="text-sm leading-relaxed text-[var(--dim)]">
            在这里打字跟 Muse 聊，搜索、保存点页面按钮。
          </p>
        )}
        <div className="space-y-2">
          {messages.map((m, i) => (
            <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
              <p
                className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm leading-relaxed ${
                  m.role === "user"
                    ? "bg-[var(--accent)] text-white"
                    : "bg-[var(--bg)] text-[var(--text)]"
                }`}
              >
                {m.content}
              </p>
            </div>
          ))}
          {chat.isPending && (
            <p className="text-sm text-[var(--dim)]" role="status">
              Muse 正在想…
            </p>
          )}
          {error && (
            <p className="text-sm font-semibold text-[var(--amber)]" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
      <form onSubmit={send} className="flex items-center gap-2 border-t border-[var(--border)] px-3 pb-safe pt-2">
        <input
          aria-label="给 Muse 发消息"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="打字跟 Muse 说…"
          maxLength={2000}
          className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-base outline-none"
        />
        <button
          type="submit"
          aria-label="发送消息给 Muse"
          disabled={!input.trim() || chat.isPending}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent)] text-white disabled:opacity-50"
        >
          <Send className="h-4.5 w-4.5" aria-hidden="true" />
        </button>
      </form>
    </section>
  );
}

/* ---------------- 搜索 ---------------- */

/* 信息搜索里的筛选：先缩小范围，再勾选导入。搜索结果本身不保存，
   只有用户勾选导入（单次最多 20 条）或单条收藏的，才会存进去。 */
const MAX_IMPORT_ONCE = 20;

const MAX_ANALYZE_ONCE = 15;

function splitKeywords(s: string): string[] {
  return s.split(/[,，、\s]+/).map((w) => w.trim().toLowerCase()).filter(Boolean);
}

/* 把搜索结果的时间标记粗略换算成「多少天前」；认不出来返回 null（时间不明）。 */
function ageDaysOf(label: string): number | null {
  const t = label.trim().toLowerCase();
  if (!t) return null;
  if (/刚刚|今天|today|just now/.test(t)) return 0;
  if (/昨天|yesterday/.test(t)) return 1;
  if (/前天/.test(t)) return 2;
  if (/上周|last week/.test(t)) return 7;
  if (/上个月|last month/.test(t)) return 30;
  if (/去年|last year/.test(t)) return 365;
  if (/前年/.test(t)) return 730;
  const rel = t.match(/(\d+)\s*(分钟|小时|天|周|个月|月|年|minutes?|hours?|days?|weeks?|months?|years?)\s*(前|ago)/);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2] ?? "";
    if (/分钟|minute/.test(unit)) return 0;
    if (/小时|hour/.test(unit)) return n < 24 ? 0 : Math.floor(n / 24);
    if (/^天|day/.test(unit)) return n;
    if (/周|week/.test(unit)) return n * 7;
    if (/月|month/.test(unit)) return n * 30;
    if (/年|year/.test(unit)) return n * 365;
  }
  const date = t.match(/(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})/);
  if (date) {
    const d = new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
    if (!Number.isNaN(d.getTime())) return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
  }
  const yearOnly = t.match(/(20\d{2})\s*年/);
  if (yearOnly) {
    const d = new Date(Number(yearOnly[1]), 5, 1);
    return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86400000));
  }
  return null;
}

function SearchTab(props: {
  data: State;
  searchData: SearchData | null;
  searching: boolean;
  searchingMode: Mode;
  savedUrls: Set<string>;
  onSearch: (q: string, m: Mode, watchId?: number) => void;
  onSave: (r: SearchResult) => void;
  saving: boolean;
  onAddInterest: (q: string) => void;
  onBackToSearchHome: () => void;
  onGoInterests: () => void;
  onNotice: (s: string) => void;
  invalidate: () => void;
  onGoResearch: () => void;
  onGoLibrary: () => void;
  showSnippet: boolean;
  filtersOpenByDefault: boolean;
  translateLang: TranslateLang;
  onTranslateLangChange: (lang: TranslateLang) => void;
}) {
  const { data, searchData } = props;
  const [analysis, setAnalysis] = useState<{ text: string; items: SearchResult[] } | null>(null);
  const [showFilters, setShowFilters] = useState(props.filtersOpenByDefault);
  const [mustKeywords, setMustKeywords] = useState("");
  const [excludeKeywords, setExcludeKeywords] = useState("");
  const [timeRange, setTimeRange] = useState<"all" | "7" | "30" | "90" | "365">("all");
  const [kindFilter, setKindFilter] = useState<"all" | "x_post" | "aggregator" | "report">("all");
  const [onlyUnsaved, setOnlyUnsaved] = useState(false);
  const [includeUnknownTime, setIncludeUnknownTime] = useState(false);
  const [sort, setSort] = useState<"relevance" | "newest" | "kind" | "hottest">("relevance");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [importImportant, setImportImportant] = useState(false);
  const [importTags, setImportTags] = useState("");
  const translateLang = props.translateLang;
  const setTranslateLang = props.onTranslateLangChange;
  const [translations, setTranslations] = useState<Record<string, Translation>>(loadTranslationCache);
  const [shownTranslations, setShownTranslations] = useState<Set<string>>(new Set());
  // 每条各自记翻译进度：可同时翻译多条，互不干扰；失败就地提示并可重试
  const [pendingTranslations, setPendingTranslations] = useState<Record<string, number>>({});
  const [failedTranslations, setFailedTranslations] = useState<Record<string, string>>({});
  // 「添加到关注账号」就地反馈：点下立刻变「添加中…」，服务端确认写入后
  // 就地变「已在关注列表」，失败就在这张卡片里报错——不能点了像没反应，
  // 也不能只靠页面顶部的提示（用户多半已经滚到下面了）。
  const [pendingFollow, setPendingFollow] = useState<Set<string>>(new Set());
  const [justFollowed, setJustFollowed] = useState<Set<string>>(new Set());
  const [followMessages, setFollowMessages] = useState<Record<string, string>>({});
  const [followErrors, setFollowErrors] = useState<Record<string, string>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  // 账号可能找到几百个，先显示前 30 个，点一下再多显示 60 个，
  // 免得一次渲染几百张卡片把手机卡住
  const [accountVisible, setAccountVisible] = useState(30);
  // 内容结果也可能上百条，先显示前 40 条，点一下再多显示 40 条
  const [resultVisible, setResultVisible] = useState(40);
  useEffect(() => {
    saveTranslationCache(translations);
  }, [translations]);
  useEffect(() => {
    if (Object.keys(pendingTranslations).length === 0) return;
    const timer = setInterval(() => setNowMs(Date.now()), 500);
    return () => clearInterval(timer);
  }, [pendingTranslations]);

  // 新搜一批，筛选和勾选都重新开始，避免把上一批的选择带过来误导入。
  useEffect(() => {
    setAnalysis(null);
    setMustKeywords("");
    setExcludeKeywords("");
    setTimeRange("all");
    setKindFilter("all");
    setOnlyUnsaved(false);
    setIncludeUnknownTime(false);
    setSort("relevance");
    setSelected(new Set());
    setHidden(new Set());
    setImportImportant(false);
    setImportTags("");
    setAccountVisible(30);
    setResultVisible(40);
    setShowFilters(props.filtersOpenByDefault);
    // 译文不清空：同一条再出现时点「看译文」立刻显示，不用重新等
  }, [searchData]);

  const allResults = useMemo(() => searchData?.results ?? [], [searchData]);
  // 项目里已关注的账号（研究方向页的关注列表，不是推特上的关注）。
  // 刚添加成功的也算在内：服务端已确认写入，不等列表刷新回来按钮就先变好。
  const followedHandles = useMemo(
    () =>
      new Set([
        ...data.watchlist
          .filter((w) => w.kind === "account")
          .map((w) => w.value.replace(/^@/, "").toLowerCase()),
        ...justFollowed,
      ]),
    [data.watchlist, justFollowed],
  );

  const followAccount = useMutation({
    mutationFn: (handle: string) =>
      api.addWatch({ kind: "account", value: `@${handle.replace(/^@+/, "")}` }),
    onMutate: (handle) => {
      const key = handle.replace(/^@+/, "").toLowerCase();
      setPendingFollow((prev) => new Set(prev).add(key));
      setFollowErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      setFollowMessages((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    },
    onSuccess: (res, handle) => {
      const key = handle.replace(/^@+/, "").toLowerCase();
      const text = res.alreadyExists
        ? `${res.value} 已经在关注列表里了（关注列表共 ${res.watchlistCount} 个），点「研究方向」添加关注模块里的「管理X账号」能看到。`
        : `已把 ${res.value} 添加到关注账号（关注列表现在共 ${res.watchlistCount} 个），点「研究方向」添加关注模块里的「管理X账号」能看到。`;
      setJustFollowed((prev) => new Set(prev).add(key));
      setFollowMessages((prev) => ({ ...prev, [key]: text }));
      props.onNotice(text);
    },
    onError: (error, handle) => {
      const key = handle.replace(/^@+/, "").toLowerCase();
      const detail = error instanceof Error && error.message ? `：${error.message}` : "";
      const text = `添加 @${handle.replace(/^@+/, "")} 到关注账号失败${detail}。没有加进去，请再点一次「添加到关注账号」重试。`;
      setFollowErrors((prev) => ({ ...prev, [key]: text }));
      props.onNotice(text);
    },
    onSettled: (_data, _error, handle) => {
      const key = handle.replace(/^@+/, "").toLowerCase();
      setPendingFollow((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
      props.invalidate();
    },
  });
  const counts = useMemo(() => {
    const c = { x_post: 0, aggregator: 0, report: 0, manual: 0 };
    for (const r of allResults) c[r.kind] += 1;
    return c;
  }, [allResults]);

  const filtered = useMemo(() => {
    const must = splitKeywords(mustKeywords);
    const exclude = splitKeywords(excludeKeywords);
    const maxAge = timeRange === "all" ? null : Number(timeRange);
    const out = allResults.filter((r) => {
      if (hidden.has(r.url)) return false;
      if (kindFilter !== "all" && r.kind !== kindFilter) return false;
      if (onlyUnsaved && props.savedUrls.has(r.url)) return false;
      const hay = `${r.title} ${r.snippet} ${r.handle ?? ""} ${r.source}`.toLowerCase();
      if (must.some((w) => !hay.includes(w))) return false;
      if (exclude.some((w) => hay.includes(w))) return false;
      if (maxAge !== null) {
        const age = ageDaysOf(r.publishedLabel);
        if (age === null) {
          if (!includeUnknownTime) return false;
        } else if (age > maxAge) return false;
      }
      return true;
    });
    if (sort === "newest") {
      out.sort((a, b) => (ageDaysOf(a.publishedLabel) ?? 99999) - (ageDaysOf(b.publishedLabel) ?? 99999));
    } else if (sort === "hottest") {
      out.sort((a, b) => (b.heatScore ?? 0) - (a.heatScore ?? 0) || a.rank - b.rank);
    } else if (sort === "kind") {
      const order: Record<string, number> = { x_post: 0, aggregator: 1, report: 2, manual: 3 };
      out.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
    }
    return out;
  }, [allResults, hidden, kindFilter, onlyUnsaved, mustKeywords, excludeKeywords, timeRange, includeUnknownTime, sort, props.savedUrls]);

  const selectedResults = useMemo(
    () => allResults.filter((r) => selected.has(r.url) && !hidden.has(r.url)),
    [allResults, selected, hidden],
  );
  // 结果可能上百条，界面分批显示；全选只选当前显示的这批
  const visibleFiltered = filtered.slice(0, resultVisible);
  const allFilteredSelected =
    visibleFiltered.length > 0 && visibleFiltered.every((r) => selected.has(r.url));
  const hasActiveFilter =
    mustKeywords.trim() !== "" ||
    excludeKeywords.trim() !== "" ||
    timeRange !== "all" ||
    kindFilter !== "all" ||
    onlyUnsaved;

  const clearFilters = () => {
    setMustKeywords("");
    setExcludeKeywords("");
    setTimeRange("all");
    setKindFilter("all");
    setOnlyUnsaved(false);
    setIncludeUnknownTime(false);
  };

  const toggleSelect = (url: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
  };

  const analyze = useMutation({
    mutationFn: (items: SearchResult[]) =>
      api.analyzeResults({
        query: searchData?.query ?? "",
        results: items.map((r) => ({
          title: r.title,
          url: r.url,
          source: r.source,
          snippet: r.snippet,
          kind: r.kind,
          handle: r.handle,
        })),
      }),
    onSuccess: (res, items) => {
      setAnalysis({ text: res.analysis, items });
      props.onNotice(res.message);
    },
    onError: () => props.onNotice("分析失败，请再试一次。"),
  });

  const runTranslate = async (r: SearchResult, lang: TranslateLang) => {
    const key = translationKey(r.url, lang);
    if (pendingTranslations[key]) return;
    setPendingTranslations((prev) => ({ ...prev, [key]: Date.now() }));
    setNowMs(Date.now());
    setFailedTranslations((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      const res = await api.translateResult({
        title: r.title,
        snippet: r.snippet,
        targetLanguage: lang,
      });
      if (!res.ok) {
        setFailedTranslations((prev) => ({ ...prev, [key]: res.message }));
        return;
      }
      setTranslations((prev) => ({
        ...prev,
        [key]: { lang, title: res.title, snippet: res.snippet },
      }));
      setShownTranslations((prev) => new Set(prev).add(key));
    } catch {
      setFailedTranslations((prev) => ({
        ...prev,
        [key]: "翻译这次没成功，点「重新翻译」再试。",
      }));
    } finally {
      setPendingTranslations((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const onTranslateClick = (r: SearchResult) => {
    const key = translationKey(r.url, translateLang);
    if (pendingTranslations[key]) return;
    if (translations[key]) {
      setShownTranslations((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
      return;
    }
    void runTranslate(r, translateLang);
  };

  const saveAsTopic = useMutation({
    mutationFn: (args: { items: SearchResult[]; brief: string }) =>
      api.saveAnalysisAsTopic({
        title: `研究：${searchData?.query ?? ""}`,
        brief: args.brief,
        originQuery: searchData?.query ?? "",
        items: args.items.map((r) => ({
          title: r.title,
          url: r.url,
          source: r.source,
          snippet: r.snippet,
          kind: r.kind,
          handle: r.handle,
          publishedLabel: r.publishedLabel,
          imageUrl: r.imageUrl ?? "",
          videoUrl: r.videoUrl ?? "",
          videoPosterUrl: r.videoPosterUrl ?? "",
          heatScore: r.heatScore ?? 0,
        })),
      }),
    onSuccess: (res) => {
      props.onNotice(`已存为研究主题，新存入 ${res.savedCount} 条到「已存信息」，去「信息发掘」里继续。`);
      props.onGoResearch();
    },
    onError: () => props.onNotice("存为研究主题失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  const importSelected = useMutation({
    mutationFn: (items: SearchResult[]) =>
      api.bulkSaveItems({
        originQuery: searchData?.query ?? "",
        status: importImportant ? "important" : "todo",
        tags: importTags.trim(),
        items: items.map((r) => ({
          title: r.title,
          url: r.url,
          source: r.source,
          snippet: r.snippet,
          kind: r.kind,
          handle: r.handle,
          publishedLabel: r.publishedLabel,
          imageUrl: r.imageUrl ?? "",
          videoUrl: r.videoUrl ?? "",
          videoPosterUrl: r.videoPosterUrl ?? "",
          heatScore: r.heatScore ?? 0,
        })),
      }),
    onSuccess: (res) => {
      setSelected(new Set());
      props.onNotice(
        res.savedCount > 0
          ? `已把勾选的 ${res.savedCount} 条存进「已存信息」${res.alreadyCount ? `（${res.alreadyCount} 条之前就在里面）` : ""}。没勾选的没有存进去。`
          : "勾选的这些之前都已经存好了。",
      );
    },
    onError: () => props.onNotice("导入失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  const copyAccount = async (account: DiscoveredAccount) => {
    try {
      await navigator.clipboard.writeText(`@${account.handle}\n${account.profileUrl}`);
      props.onNotice(`已复制 @${account.handle} 和主页链接。`);
    } catch {
      props.onNotice(`复制没成功，账号是 @${account.handle}，主页 ${account.profileUrl}`);
    }
  };

  const copyAllAccounts = async (accounts: DiscoveredAccount[]) => {
    const text = accounts.map((a) => `@${a.handle}\n${a.profileUrl}`).join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      props.onNotice(`已复制 ${accounts.length} 个账号和主页链接。`);
    } catch {
      props.onNotice("复制没成功，可以逐个点账号卡片上的「复制账号」。");
    }
  };

  const copySelectedLinks = async () => {
    const text = selectedResults.map((r) => `${r.title}\n${r.url}`).join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      props.onNotice(`已复制勾选的 ${selectedResults.length} 条标题和链接。`);
    } catch {
      props.onNotice("复制没成功，可以逐条点「打开原文」复制链接。");
    }
  };

  if (props.searching) {
    return (
      <div className="py-14 text-center">
        <Search className="mx-auto h-8 w-8 animate-pulse text-[var(--accent)]" aria-hidden="true" />
        <p className="mt-3 font-semibold">
          {props.searchingMode === "accounts" ? "正在搜X账号…" : "正在搜 X 上的公开信息…"}
        </p>
        <p className="mt-1 text-sm text-[var(--dim)]">
          {props.searchingMode === "accounts"
            ? "中英文一起大范围搜，还拆了子方向分别找，整理出的账号会多不少，稍等一会儿。"
            : "帖子线索、账号动态和相关报道一起找，稍等几秒。"}
        </p>
        <p className="mt-1 text-sm text-[var(--dim)]">搜完会停留在结果页，不会自动返回。</p>
      </div>
    );
  }

  if (!searchData) {
    return (
      <section className="pt-3">
        {data.hits.length > 0 && (
          <button
            type="button"
            onClick={props.onGoInterests}
            className="mb-5 flex w-full items-center gap-3 rounded-2xl bg-[var(--accent)] p-4 text-left text-white shadow-sm"
          >
            <Moon className="h-6 w-6 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block font-black">离线搜集箱有 {data.hits.length} 条提炼后的新结果</span>
              <span className="block text-sm opacity-70">你不在的时候 Muse 大范围搜、提炼后只留下的少量，点开挑一挑。</span>
            </span>
            <span className="shrink-0 font-black">去看 →</span>
          </button>
        )}
        <h2 className="text-base font-black">信息搜索</h2>
        <p className="mt-1 text-[13px] leading-snug text-[var(--dim)]">
          搜 X 公开信息，结果筛选勾选后再存入；详细说明点小问号。
        </p>
        <h3 className="mt-3.5 text-base font-black">先试试这些</h3>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {SUGGESTIONS.map((s) => (
            <button
              key={s.label}
              type="button"
              onClick={() => props.onSearch(s.query, s.mode)}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[13px] font-semibold compact-btn"
            >
              {s.label}
            </button>
          ))}
        </div>

        {data.watchlist.length > 0 && (
          <>
            <h2 className="mt-7 text-base font-black">我关注的账号</h2>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {data.watchlist.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => props.onSearch(w.value, "account", w.id)}
                  className="mono rounded-full bg-[var(--accent)] px-3 py-1 text-[13px] font-semibold compact-btn text-white"
                >
                  {w.value}
                </button>
              ))}
            </div>
          </>
        )}

        {data.history.length > 0 && (
          <>
            <h2 className="mt-7 flex items-center gap-2 text-base font-black">
              <History className="h-4 w-4" aria-hidden="true" /> 最近搜过
            </h2>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {data.history.slice(0, 10).map((h) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => props.onSearch(h.query, (h.mode as Mode) || "all")}
                  className="rounded-full bg-[var(--surface)] px-3 py-1 text-[13px] font-medium compact-btn shadow-sm"
                >
                  {h.query}
                </button>
              ))}
            </div>
          </>
        )}

        <div className="mt-2.5 rounded-2xl bg-[var(--surface)] p-3 shadow-sm">
          <h2 className="font-black">结果怎么看</h2>
          <ul className="mt-2 space-y-2 text-[13px] leading-snug text-[var(--dim)]">
            <li className="flex items-start gap-2">
              <KindBadge kind="x_post" />
              <span>直接指向 x.com 的原帖或账号页。</span>
            </li>
            <li className="flex items-start gap-2">
              <KindBadge kind="aggregator" />
              <span>收集 X 帖子的聚合页，能看到帖子摘录和热度。</span>
            </li>
            <li className="flex items-start gap-2">
              <KindBadge kind="report" />
              <span>报道或引用了 X 帖子的文章，不是原帖本身。</span>
            </li>
          </ul>
          <p className="mt-3 text-[13px] leading-snug text-[var(--dim)]">
            勾选有用的点「存入已存信息」；离线慢慢搜去「研究方向」录兴趣点。
          </p>
        </div>
      </section>
    );
  }

  const analysisMatchesSelection =
    analysis !== null &&
    analysis.items.length === selectedResults.length &&
    analysis.items.every((r) => selected.has(r.url));

  return (
    <section className="pt-3">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <button
          type="button"
          aria-label="清除这批搜索结果，回到信息搜索首页"
          onClick={props.onBackToSearchHome}
          className="inline-flex shrink-0 items-center gap-1 rounded-xl px-2 py-1 text-[13px] font-bold text-[var(--dim)]"
        >
          清除结果
        </button>
        <h2 className="text-base font-black sm:text-lg">
          {searchData.mode === "accounts"
            ? `搜X账号：「${searchData.query}」找到 ${searchData.accounts.length} 个账号`
            : `「${searchData.query}」共 ${searchData.results.length} 条`}
        </h2>
        <p className="text-xs text-[var(--dim)] sm:text-sm">
          X原帖 {counts.x_post} · 帖子聚合 {counts.aggregator} · 相关报道 {counts.report}
        </p>
      </div>
      <p className="mt-1 text-[13px] leading-snug text-[var(--dim)]">
        {searchData.mode === "accounts"
          ? "中英文多角度搜出的账号，按出现次数排序；详细说明点小问号。"
          : `还没保存，勾选有用的再导入（单次最多 ${MAX_IMPORT_ONCE} 条）；详细说明点小问号。`}
      </p>

      {searchData.mode === "accounts" && (
        <div className="mt-3">
          {searchData.accounts.length > 0 ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 font-black">
                  <Users className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" />
                  账号列表
                </h3>
                <button
                  type="button"
                  onClick={() => void copyAllAccounts(searchData.accounts)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[13px] font-bold"
                >
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" /> 复制全部账号
                </button>
              </div>
              <ul className="mt-2.5 space-y-2.5">
                {searchData.accounts.slice(0, accountVisible).map(
                  (account) => (
                  <li
                    key={account.handle.toLowerCase()}
                    className="rounded-xl border-2 border-transparent bg-[var(--surface)] px-2.5 py-2 shadow-sm"
                  >
                    <div className="flex items-start gap-2.5">
                      <AvatarBlock handle={account.handle} source={account.handle} small />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                          <span className="mono break-all text-[15px] font-black">
                            @{account.handle}
                          </span>
                          <KindBadge kind={account.sampleKind} />
                          {account.evidenceCount > 1 && (
                            <span className="rounded-md bg-[var(--bg)] px-1.5 py-px text-[11px] font-semibold text-[var(--dim)]">
                              这批结果里出现 {account.evidenceCount} 次
                            </span>
                          )}
                          {account.publishedLabel && (
                            <span className="text-xs text-[var(--dim)]">{account.publishedLabel}</span>
                          )}
                        </div>
                        <a
                          href={account.sampleUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-1 line-clamp-2 block text-sm font-bold leading-snug"
                        >
                          {account.sampleTitle}
                        </a>
                        {props.showSnippet && account.sampleSnippet && (
                          <p className="mt-1 line-clamp-2 text-sm leading-[1.55] text-[var(--dim)]">
                            {account.sampleSnippet}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-[var(--border)] pt-2.5">
                      <a
                        href={account.profileUrl}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`去 @${account.handle} 的主页看新帖`}
                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--accent)] px-3 py-1.5 text-[13px] font-bold text-white"
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> 去主页看新帖
                      </a>
                      <button
                        type="button"
                        aria-label={`在这里看 @${account.handle} 的最近动态`}
                        onClick={() => props.onSearch(`@${account.handle}`, "account")}
                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--border)] px-3 py-1.5 text-[13px] font-bold"
                      >
                        <Eye className="h-3.5 w-3.5" aria-hidden="true" /> 看最近动态
                      </button>
                      <button
                        type="button"
                        aria-label={`复制账号 @${account.handle} 和主页链接`}
                        onClick={() => void copyAccount(account)}
                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--border)] px-3 py-1.5 text-[13px] font-bold"
                      >
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" /> 复制账号
                      </button>
                      {followedHandles.has(account.handle.toLowerCase()) ? (
                        <button
                          type="button"
                          disabled
                          aria-label={`@${account.handle} 已在项目关注账号列表里`}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-[var(--bg)] px-3 py-1.5 text-[13px] font-bold text-[var(--dim)]"
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden="true" /> 已在关注列表
                        </button>
                      ) : pendingFollow.has(account.handle.toLowerCase()) ? (
                        <button
                          type="button"
                          disabled
                          aria-label={`正在把 @${account.handle} 添加到项目关注账号列表`}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--border)] px-3 py-1.5 text-[13px] font-bold text-[var(--dim)]"
                        >
                          <span
                            aria-hidden="true"
                            className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-[var(--border)] border-t-[var(--accent)]"
                          />
                          添加中…
                        </button>
                      ) : (
                        <button
                          type="button"
                          aria-label={`把 @${account.handle} 添加到项目关注账号列表（研究方向里，不是推特上关注）`}
                          onClick={() => followAccount.mutate(account.handle)}
                          className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-[var(--border)] px-3 py-1.5 text-[13px] font-bold"
                        >
                          <UserPlus className="h-3.5 w-3.5" aria-hidden="true" /> 添加到关注账号
                        </button>
                      )}
                    </div>
                    {followMessages[account.handle.toLowerCase()] && (
                      <p role="status" className="mt-2 text-[13px] font-semibold leading-snug text-[var(--accent)]">
                        {followMessages[account.handle.toLowerCase()]}
                      </p>
                    )}
                    {followErrors[account.handle.toLowerCase()] && (
                      <p role="alert" className="mt-2 text-[13px] font-semibold leading-snug text-[#f4212e]">
                        {followErrors[account.handle.toLowerCase()]}
                      </p>
                    )}
                    </li>
                  ),
                )}
              </ul>
              {searchData.accounts.length > 30 && (
                <button
                  type="button"
                  aria-expanded={accountVisible >= searchData.accounts.length}
                  onClick={() =>
                    setAccountVisible((v) =>
                      v >= searchData.accounts.length ? 30 : v + 60,
                    )
                  }
                  className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-sm font-bold shadow-sm compact-input"
                >
                  {accountVisible >= searchData.accounts.length
                    ? `只显示前 30 个账号（共 ${searchData.accounts.length} 个）`
                    : `再显示 60 个账号（已显示 ${Math.min(accountVisible, searchData.accounts.length)} / 共 ${searchData.accounts.length} 个）`}
                </button>
              )}
            </>
          ) : (
            <div className="rounded-xl bg-[var(--surface)] p-4 text-center shadow-sm">
              <p className="font-bold">这批结果里没整理出明确的账号。</p>
              <p className="mt-1 text-[13px] leading-snug text-[var(--dim)]">
                {searchData.message || "换个说法，或加上英文名再试试，如把「人工智能」换成 AI。"}
              </p>
            </div>
          )}
          <p className="mt-3 text-xs text-[var(--dim)]">下面还有相关帖子线索。</p>
          {searchData.results.length > 0 && (
            <h3 className="mt-3.5 font-black">相关帖子线索 · {searchData.results.length} 条</h3>
          )}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-1.5">
        <button
          type="button"
          aria-expanded={showFilters}
          onClick={() => setShowFilters((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-1.5 text-[13px] font-bold text-white"
        >
          <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
          {showFilters ? "收起筛选" : "筛选缩小范围"}
          {hasActiveFilter ? `（显示 ${filtered.length}/${allResults.length} 条）` : ""}
        </button>
        <button
          type="button"
          aria-label="录为兴趣点，离线提炼搜集"
          onClick={() => props.onAddInterest(searchData.query)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 py-1.5 text-[13px] font-bold text-white"
        >
          <Moon className="h-4 w-4" aria-hidden="true" /> 录为兴趣点
        </button>
        <label className="inline-flex items-center gap-1.5 text-[13px] font-bold">
          翻译成
          <select
            aria-label="翻译成哪种语言"
            value={translateLang}
            onChange={(e) => setTranslateLang(e.target.value as TranslateLang)}
            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-[13px] font-bold outline-none"
          >
            {TRANSLATE_LANGS.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {showFilters && searchData.results.length > 0 && (
        <div className="mt-3 rounded-2xl bg-[var(--surface)] p-3 shadow-sm">
          <h3 className="font-black">筛选缩小范围</h3>
          <p className="mt-1 text-[13px] leading-snug text-[var(--dim)]">
            在这一批结果里加关键词、时间、类型继续缩小。
          </p>
          <label className="mt-3 block text-sm font-bold" htmlFor="search-must-keywords">
            必须包含的关键词（多个用空格隔开，全部都要有）
          </label>
          <input
            id="search-must-keywords"
            value={mustKeywords}
            onChange={(e) => setMustKeywords(e.target.value)}
            placeholder="如：发布 价格 @OpenAI"
            className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-base outline-none compact-input"
          />
          <label className="mt-3 block text-sm font-bold" htmlFor="search-exclude-keywords">
            不要包含的关键词（多个用空格隔开）
          </label>
          <input
            id="search-exclude-keywords"
            value={excludeKeywords}
            onChange={(e) => setExcludeKeywords(e.target.value)}
            placeholder="如：广告 抽奖 转发"
            className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-base outline-none compact-input"
          />
          <div className="mt-3 grid grid-cols-3 gap-2">
            <label className="block text-sm font-bold">
              时间范围
              <select
                aria-label="按时间范围筛选搜索结果"
                value={timeRange}
                onChange={(e) => setTimeRange(e.target.value as typeof timeRange)}
                className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-sm outline-none compact-input"
              >
                <option value="all">不限时间</option>
                <option value="7">最近 7 天</option>
                <option value="30">最近 1 个月</option>
                <option value="90">最近 3 个月</option>
                <option value="365">最近 1 年</option>
              </select>
            </label>
            <label className="block text-sm font-bold">
              类型
              <select
                aria-label="按类型筛选搜索结果"
                value={kindFilter}
                onChange={(e) => setKindFilter(e.target.value as typeof kindFilter)}
                className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-sm outline-none compact-input"
              >
                <option value="all">全部类型</option>
                <option value="x_post">只看 X 原帖</option>
                <option value="aggregator">只看帖子聚合</option>
                <option value="report">只看相关报道</option>
              </select>
            </label>
            <label className="block text-sm font-bold">
              排序
              <select
                aria-label="搜索结果排序方式"
                value={sort}
                onChange={(e) => setSort(e.target.value as typeof sort)}
                className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-sm outline-none compact-input"
              >
                <option value="relevance">最相关在前</option>
                <option value="hottest">最热的在前</option>
                <option value="newest">最新的在前</option>
                <option value="kind">原帖在前</option>
              </select>
            </label>
          </div>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm font-medium">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                aria-label="只看还没存的搜索结果"
                checked={onlyUnsaved}
                onChange={(e) => setOnlyUnsaved(e.target.checked)}
                className="h-5 w-5 accent-[#1d9bf0]"
              />
              只看还没存的
            </label>
            {timeRange !== "all" && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  aria-label="时间不明的搜索结果也显示"
                  checked={includeUnknownTime}
                  onChange={(e) => setIncludeUnknownTime(e.target.checked)}
                  className="h-5 w-5 accent-[#1d9bf0]"
                />
                时间不明的也显示
              </label>
            )}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-2">
            <span className="text-sm font-bold" role="status">
              筛选后显示 {filtered.length} 条 / 本批共 {allResults.length} 条
              {hidden.size > 0 ? `（已隐藏 ${hidden.size} 条）` : ""}
            </span>
            <span className="flex-1" />
            {hidden.size > 0 && (
              <button
                type="button"
                onClick={() => setHidden(new Set())}
                className="rounded-full border border-[var(--border)] px-2.5 py-1 text-[13px] font-bold compact-btn"
              >
                恢复显示隐藏的
              </button>
            )}
            {hasActiveFilter && (
              <button
                type="button"
                onClick={clearFilters}
                className="rounded-full border border-[var(--border)] px-2.5 py-1 text-[13px] font-bold compact-btn"
              >
                清除筛选
              </button>
            )}
          </div>
          <p className="mt-2 text-[13px] leading-snug text-[var(--dim)]">
            想从更大范围找，带着限定词重新搜索：
          </p>
          <button
            type="button"
            disabled={mustKeywords.trim() === ""}
            onClick={() =>
              props.onSearch(`${searchData.query} ${mustKeywords.trim()}`, searchData.mode as Mode)
            }
            className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-50"
          >
            <Search className="h-4 w-4" aria-hidden="true" />
            {mustKeywords.trim()
              ? `带着「${mustKeywords.trim()}」重新搜索`
              : "先在上面填限定词，再带着它重新搜索"}
          </button>
        </div>
      )}

      {analysis && (
        <div className="mt-2.5 rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-3 shadow-sm">
          <h3 className="flex items-center gap-2 font-black">
            <Sparkles className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" />
            对勾选的 {analysis.items.length} 条的分析
          </h3>
          <div className="mt-2"><Markdownish text={analysis.text} /></div>
          <button
            type="button"
            disabled={saveAsTopic.isPending}
            onClick={() => saveAsTopic.mutate({ items: analysis.items, brief: analysis.text })}
            className="mt-2 rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-bold compact-btn text-white disabled:opacity-60"
          >
            {saveAsTopic.isPending ? "保存中…" : `存为研究主题（连同这 ${analysis.items.length} 条）`}
          </button>
        </div>
      )}

      {searchData.results.length === 0 && (
        <div className="mt-2.5 rounded-2xl bg-[var(--surface)] p-3.5 text-center shadow-sm">
          <p className="font-semibold">{searchData.message || "没搜到相关公开信息。"}</p>
          <p className="mt-1 text-sm text-[var(--dim)]">试试英文名、@账号，或换到「热门话题」「中文热点」模式。</p>
        </div>
      )}

      {searchData.results.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-[var(--surface)] px-3 py-2 shadow-sm">
          <label className="flex items-center gap-2 text-sm font-bold">
            <input
              type="checkbox"
              aria-label="全选当前显示的搜索结果"
              checked={allFilteredSelected}
              ref={(el) => {
                if (el) el.indeterminate = !allFilteredSelected && visibleFiltered.some((r) => selected.has(r.url));
              }}
              onChange={(e) => {
                setSelected((prev) => {
                  const next = new Set(prev);
                  for (const r of visibleFiltered) {
                    if (e.target.checked) next.add(r.url);
                    else next.delete(r.url);
                  }
                  return next;
                });
              }}
              className="compact-checkbox h-4 w-4 shrink-0 accent-[#1d9bf0]"
            />
            全选当前显示的（{visibleFiltered.length} 条）
          </label>
          <span className="text-sm font-semibold text-[var(--dim)]" role="status">
            已勾选 {selectedResults.length} 条
          </span>
          {selectedResults.length > 0 && (
            <button
              type="button"
              onClick={() => setSelected(new Set())}
              className="text-sm font-bold text-[var(--accent)]"
            >
              清空勾选
            </button>
          )}
        </div>
      )}

      {searchData.results.length > 0 && filtered.length === 0 && (
        <div className="mt-2.5 rounded-2xl bg-[var(--surface)] p-3.5 text-center shadow-sm">
          <p className="font-semibold">筛选后没有结果了。</p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            放宽一点：去掉一个关键词、把时间范围改大，或勾上「时间不明的也显示」。
          </p>
          <button
            type="button"
            onClick={() => {
              clearFilters();
              setHidden(new Set());
            }}
            className="mt-2 rounded-full bg-[var(--accent)] px-5 py-2 font-bold text-white"
          >
            清除筛选，看全部 {allResults.length} 条
          </button>
        </div>
      )}

      <ul className="mt-2.5 space-y-2.5">
        {visibleFiltered.map((r) => {
          const saved = props.savedUrls.has(r.url);
          const isSelected = selected.has(r.url);
          const tKey = translationKey(r.url, translateLang);
          const translation = translations[tKey];
          const translationShown = shownTranslations.has(tKey);
          const translateStartedAt = pendingTranslations[tKey];
          const translating = translateStartedAt !== undefined;
          const translateSeconds = translating
            ? Math.max(0, Math.floor((nowMs - translateStartedAt) / 1000))
            : 0;
          const translateFailed = failedTranslations[tKey];
          const translateLangLabel =
            TRANSLATE_LANGS.find((l) => l.id === translateLang)?.label ?? "中文";
          return (
            <li
              key={r.url}
              className={`rounded-xl bg-[var(--surface)] px-2.5 py-2 shadow-sm ${
                isSelected ? "border-2 border-[var(--accent)]" : "border-2 border-transparent"
              }`}
            >
              {/* 勾选框和头像放在上面一行，标题摘要在下面占满整行，不被挤到右边 */}
              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                {/* 小选择框；label 的内边距配负外边距，点按范围仍够大 */}
                <label
                  className="-m-1.5 flex shrink-0 items-center p-1.5"
                  aria-label={`勾选「${r.title}」`}
                >
                  <input
                    type="checkbox"
                    aria-label={`勾选「${r.title}」`}
                    checked={isSelected}
                    onChange={() => toggleSelect(r.url)}
                    className="compact-checkbox h-4 w-4 shrink-0 accent-[#1d9bf0]"
                  />
                </label>
                <AvatarBlock handle={r.handle} source={r.source} small />
                {r.handle && <span className="mono text-[13px] font-bold">@{r.handle}</span>}
                <KindBadge kind={r.kind} />
                <span className="mono min-w-0 truncate text-xs text-[var(--dim)]">{r.source}</span>
                {r.publishedLabel && (
                  <span className="shrink-0 text-xs text-[var(--dim)]">{r.publishedLabel}</span>
                )}
                {saved && (
                  <span className="shrink-0 rounded-md bg-[var(--bg)] px-2 py-0.5 text-xs font-semibold text-[var(--dim)]">
                    已存好
                  </span>
                )}
                <HeatBadge heatScore={r.heatScore} repeatCount={r.repeatCount} />
                <button
                  type="button"
                  aria-label={`把「${r.title}」翻译成${translateLangLabel}`}
                  disabled={translating}
                  onClick={() => onTranslateClick(r)}
                  className="ml-auto inline-flex min-h-9 shrink-0 items-center gap-1 rounded-lg bg-[var(--bg)] px-3 py-1.5 text-[13px] font-bold text-[var(--accent)] disabled:opacity-70"
                >
                  <Languages className="h-4 w-4" aria-hidden="true" />
                  {translating
                    ? `翻译中 ${translateSeconds}秒`
                    : translation
                      ? translationShown
                        ? "收起译文"
                        : "看译文"
                      : translateFailed
                        ? "重新翻译"
                        : "翻译"}
                </button>
              </div>
              <a
                href={r.url}
                target="_blank"
                rel="noreferrer"
                className="mt-1 block text-[15px] font-bold leading-snug"
              >
                {r.title}
              </a>
              {props.showSnippet && r.snippet && (
                <p className="mt-1 text-sm leading-[1.55] text-[var(--dim)]">{r.snippet}</p>
              )}
              <MediaBlock
                title={r.title}
                url={r.url}
                imageUrl={r.imageUrl}
                videoUrl={r.videoUrl}
                videoPosterUrl={r.videoPosterUrl}
              />
              {translating && (
                <div
                  role="status"
                  className="mt-2 flex items-center gap-2.5 rounded-lg bg-[var(--bg)] px-2.5 py-1.5"
                >
                  <span
                    aria-hidden="true"
                    className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-[var(--border)] border-t-[var(--accent)]"
                  />
                  <p className="text-sm leading-snug">
                    正在翻译成{translateLangLabel}…已等 {translateSeconds} 秒。通常几秒，慢时十几秒，
                    译好直接出现在这里，不用刷新。
                  </p>
                </div>
              )}
              {!translating && translateFailed && !translation && (
                <div role="alert" className="mt-2 rounded-lg bg-[var(--bg)] px-2.5 py-1.5">
                  <p className="text-sm leading-snug">{translateFailed}</p>
                  <button
                    type="button"
                    aria-label={`重新翻译「${r.title}」`}
                    onClick={() => void runTranslate(r, translateLang)}
                    className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-2.5 py-1 text-[13px] font-bold compact-btn text-white"
                  >
                    <Languages className="h-4 w-4" aria-hidden="true" /> 重新翻译
                  </button>
                </div>
              )}
              {translation && translationShown && (
                <div className="mt-2 rounded-lg bg-[var(--bg)] px-2.5 py-2">
                  <div className="flex items-center gap-2">
                    <p className="text-[11px] font-bold text-[var(--accent)]">
                      译文（{translateLangLabel}）
                    </p>
                    <button
                      type="button"
                      aria-label={`重新翻译「${r.title}」`}
                      disabled={translating}
                      onClick={() => void runTranslate(r, translateLang)}
                      className="ml-auto shrink-0 rounded-md px-2 py-0.5 text-[11px] font-bold text-[var(--dim)] disabled:opacity-60"
                    >
                      {translating ? "翻译中…" : "重新翻译"}
                    </button>
                  </div>
                  <p className="mt-0.5 text-sm font-bold leading-snug">{translation.title}</p>
                  {translation.snippet && (
                    <p className="mt-1 text-sm leading-[1.55]">{translation.snippet}</p>
                  )}
                </div>
              )}
              {r.handles.length > 1 && (
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {r.handles.slice(0, 5).map((h) => (
                    <button
                      key={h}
                      type="button"
                      onClick={() => props.onSearch(`@${h}`, "account")}
                      aria-label={`查看 @${h} 的动态`}
                      className="mono rounded-md bg-[var(--bg)] px-2 py-0.5 text-xs font-semibold text-[var(--accent)]"
                    >
                      @{h}
                    </button>
                  ))}
                </div>
              )}
              <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-[var(--border)] pt-2.5">
                <button
                  type="button"
                  disabled={saved || props.saving}
                  onClick={() => props.onSave(r)}
                  className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[13px] font-bold whitespace-nowrap ${
                    saved
                      ? "bg-[var(--bg)] text-[var(--dim)]"
                      : "bg-[var(--accent)] text-white disabled:opacity-60"
                  }`}
                >
                  {saved ? (
                    <>
                      <BookmarkCheck className="h-3.5 w-3.5" aria-hidden="true" /> 已存好
                    </>
                  ) : (
                    <>
                      <Bookmark className="h-3.5 w-3.5" aria-hidden="true" /> 导入这条
                    </>
                  )}
                </button>
                <a
                  href={r.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] px-2.5 py-1.5 text-[13px] font-bold whitespace-nowrap"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" /> 打开原文
                </a>
                {r.handle &&
                  (followedHandles.has(r.handle.toLowerCase()) ? (
                    <button
                      type="button"
                      disabled
                      aria-label={`@${r.handle} 已在项目关注账号列表里`}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg)] px-2.5 py-1.5 text-[13px] font-bold whitespace-nowrap text-[var(--dim)]"
                    >
                      <Check className="h-3.5 w-3.5" aria-hidden="true" /> 已在关注列表
                    </button>
                  ) : pendingFollow.has(r.handle.toLowerCase()) ? (
                    <button
                      type="button"
                      disabled
                      aria-label={`正在把 @${r.handle} 添加到项目关注账号列表`}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] px-2.5 py-1.5 text-[13px] font-bold whitespace-nowrap text-[var(--dim)]"
                    >
                      <span
                        aria-hidden="true"
                        className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-[var(--border)] border-t-[var(--accent)]"
                      />
                      添加中…
                    </button>
                  ) : (
                    <button
                      type="button"
                      aria-label={`把 @${r.handle} 添加到项目关注账号列表（研究方向里，不是推特上关注）`}
                      onClick={() => followAccount.mutate(r.handle as string)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] px-2.5 py-1.5 text-[13px] font-bold whitespace-nowrap"
                    >
                      <UserPlus className="h-3.5 w-3.5" aria-hidden="true" /> 添加到关注账号 @{r.handle}
                    </button>
                  ))}
                <button
                  type="button"
                  onClick={() => {
                    setHidden((prev) => new Set(prev).add(r.url));
                    setSelected((prev) => {
                      const next = new Set(prev);
                      next.delete(r.url);
                      return next;
                    });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] px-2.5 py-1.5 text-[13px] font-bold whitespace-nowrap text-[var(--dim)]"
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" /> 隐藏
                </button>
              </div>
              {r.handle && followMessages[r.handle.toLowerCase()] && (
                <p role="status" className="mt-2 text-[13px] font-semibold leading-snug text-[var(--accent)]">
                  {followMessages[r.handle.toLowerCase()]}
                </p>
              )}
              {r.handle && followErrors[r.handle.toLowerCase()] && (
                <p role="alert" className="mt-2 text-[13px] font-semibold leading-snug text-[#f4212e]">
                  {followErrors[r.handle.toLowerCase()]}
                </p>
              )}
            </li>
          );
        })}
      </ul>

      {filtered.length > 40 && (
        <button
          type="button"
          aria-expanded={resultVisible >= filtered.length}
          onClick={() =>
            setResultVisible((v) => (v >= filtered.length ? 40 : v + 40))
          }
          className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-sm font-bold shadow-sm compact-input"
        >
          {resultVisible >= filtered.length
            ? `只显示前 40 条（共 ${filtered.length} 条）`
            : `再显示 40 条（已显示 ${visibleFiltered.length} / 共 ${filtered.length} 条）`}
        </button>
      )}

      {selectedResults.length > 0 && (
        <div className="sticky bottom-safe-offset-3 z-30 mt-2.5 rounded-2xl bg-[var(--accent)] p-3.5 text-white shadow-lg">
          <p className="font-black" role="status">
            已勾选 {selectedResults.length} 条
            {selectedResults.length > MAX_IMPORT_ONCE
              ? `，导入单次最多 ${MAX_IMPORT_ONCE} 条，先取消勾选 ${selectedResults.length - MAX_IMPORT_ONCE} 条`
              : ""}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-sm font-semibold">
              <input
                type="checkbox"
                aria-label="导入时标为重要"
                checked={importImportant}
                onChange={(e) => setImportImportant(e.target.checked)}
                className="h-5 w-5 accent-[#1d9bf0]"
              />
              导入时标为重要
            </label>
            <input
              {...FIELDS.bulkSaveItems.tags}
              aria-label="导入时加的标签（可不填）"
              value={importTags}
              onChange={(e) => setImportTags(e.target.value)}
              placeholder="导入时加标签（可不填）"
              className="min-w-0 flex-1 rounded-xl bg-[var(--surface)] px-3.5 py-2 text-sm text-[var(--text)] outline-none placeholder:text-[var(--dim)]"
            />
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={importSelected.isPending || selectedResults.length > MAX_IMPORT_ONCE}
              onClick={() => importSelected.mutate(selectedResults)}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-50"
            >
              <Bookmark className="h-4 w-4" aria-hidden="true" />
              {importSelected.isPending ? "正在导入…" : `存入已存信息（${selectedResults.length} 条）`}
            </button>
            <button
              type="button"
              disabled={analyze.isPending}
              onClick={() => {
                if (selectedResults.length > MAX_ANALYZE_ONCE) {
                  props.onNotice(`分析一次最多 ${MAX_ANALYZE_ONCE} 条，先少勾选几条再分析。`);
                  return;
                }
                analyze.mutate(selectedResults);
              }}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface)] px-3 py-1 text-[13px] font-bold compact-btn text-[var(--text)] disabled:opacity-60"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              {analyze.isPending ? "正在分析勾选的…" : "分析勾选的"}
            </button>
            <button
              type="button"
              disabled={saveAsTopic.isPending || selectedResults.length > MAX_IMPORT_ONCE}
              onClick={() =>
                saveAsTopic.mutate({
                  items: selectedResults,
                  brief: analysisMatchesSelection && analysis ? analysis.text : "",
                })
              }
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface)] px-3 py-1 text-[13px] font-bold compact-btn text-[var(--text)] disabled:opacity-50"
            >
              <FlaskConical className="h-4 w-4" aria-hidden="true" />
              {saveAsTopic.isPending ? "保存中…" : "存为研究主题"}
            </button>
            <button
              type="button"
              onClick={copySelectedLinks}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface)] px-3 py-1 text-[13px] font-bold compact-btn text-[var(--text)]"
            >
              <Copy className="h-4 w-4" aria-hidden="true" /> 复制链接
            </button>
            <button
              type="button"
              onClick={() => {
                setHidden((prev) => {
                  const next = new Set(prev);
                  for (const r of selectedResults) next.add(r.url);
                  return next;
                });
                setSelected(new Set());
                props.onNotice("已隐藏勾选的这些条，筛选区里可以恢复显示。");
              }}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface)] px-3 py-1 text-[13px] font-bold compact-btn text-[var(--text)]"
            >
              <Eye className="h-4 w-4" aria-hidden="true" /> 隐藏勾选的
            </button>
            <button
              type="button"
              onClick={() => setSelected(new Set())}
              className="rounded-full px-2.5 py-1 text-[13px] font-bold opacity-80 compact-btn"
            >
              清空勾选
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/* ---------------- 已存信息：统一管理，界面上按自己的方式看 ---------------- */

type InfoEntry = {
  key: string;
  entryType: "saved" | "hit";
  id: number;
  title: string;
  url: string;
  source: string;
  snippet: string;
  kind: string;
  handle: string | null;
  tags: string;
  status: string;
  note: string;
  originLabel: string;
  sourceType: "mine" | "claude" | "manual";
  insertedAt: string;
  insertedBy: string;
  insertSource: string;
  insertLabel: string;
  userConfirmed: boolean;
  confirmStatus: "confirmed" | "pending" | "to_delete";
  imageUrl: string;
  videoUrl: string;
  videoPosterUrl: string;
  relevance: number;
  fitScore: number;
  freshnessScore: number;
  heatScore: number;
  createdAt: string;
  savedItem?: SavedItem;
  hit?: Hit;
};

function buildEntries(data: State): InfoEntry[] {
  const entries: InfoEntry[] = [];
  for (const item of data.items) {
    const fromClaude = item.insertedBy === "muse";
    entries.push({
      key: `saved-${item.id}`,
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
            : `${INSERT_SOURCE_LABEL[item.insertSource] ?? "Muse存入"} · 搜索「${item.originQuery}」`
          : `我搜索「${item.originQuery}」`
        : item.kind === "manual"
          ? "手动加入"
          : "我收藏的",
      sourceType:
        item.insertSource === "user_manual" || item.kind === "manual"
          ? "manual"
          : fromClaude
            ? "claude"
            : "mine",
      insertedAt: item.insertedAt,
      insertedBy: item.insertedBy,
      insertSource: item.insertSource,
      insertLabel: INSERT_SOURCE_LABEL[item.insertSource] ?? "来源未记录",
      userConfirmed: item.userConfirmed,
      confirmStatus: item.confirmStatus,
      imageUrl: item.imageUrl,
      videoUrl: item.videoUrl,
      videoPosterUrl: item.videoPosterUrl,
      relevance: item.fitScore + item.freshnessScore + item.heatScore,
      fitScore: item.fitScore,
      freshnessScore: item.freshnessScore,
      heatScore: item.heatScore,
      createdAt: item.createdAt,
      savedItem: item,
    });
  }
  for (const hit of data.hits) {
    entries.push({
      key: `hit-${hit.id}`,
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
      originLabel: `Muse 按兴趣点「${hit.interestTitle}」提炼搜集`,
      sourceType: "claude",
      insertedAt: hit.insertedAt,
      insertedBy: hit.insertedBy,
      insertSource: hit.insertSource,
      insertLabel: INSERT_SOURCE_LABEL[hit.insertSource] ?? "Muse 离线搜集推荐存入",
      userConfirmed: false,
      confirmStatus: hit.confirmStatus,
      imageUrl: hit.imageUrl,
      videoUrl: hit.videoUrl,
      videoPosterUrl: hit.videoPosterUrl,
      relevance: hit.relevance,
      fitScore: hit.fitScore,
      freshnessScore: hit.freshnessScore,
      heatScore: hit.heatScore,
      createdAt: hit.createdAt,
      hit,
    });
  }
  return entries;
}

function filterSortEntries(entries: InfoEntry[], cfg: LibConfig): InfoEntry[] {
  const now = Date.now();
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const cutoff =
    cfg.timeRange === "today"
      ? dayStart.getTime()
      : cfg.timeRange === "week"
        ? now - 7 * 24 * 3600 * 1000
        : cfg.timeRange === "month"
          ? now - 30 * 24 * 3600 * 1000
          : 0;
  const kw = cfg.keyword.trim().toLowerCase();
  const out = entries.filter((e) => {
    if (cfg.pendingOnly && e.confirmStatus !== "pending") return false;
    if (cfg.source === "user") {
      if (e.sourceType !== "mine" && e.sourceType !== "manual") return false;
    } else if (cfg.source !== "all" && e.sourceType !== cfg.source) return false;
    if (cfg.kind !== "all" && e.kind !== cfg.kind) return false;
    if (cfg.status !== "all" && e.status !== cfg.status) return false;
    if (cutoff && new Date(e.insertedAt).getTime() < cutoff) return false;
    if (cfg.tag && !e.tags.split(/[,，\s]+/).filter(Boolean).includes(cfg.tag)) return false;
    if (kw) {
      const hay =
        `${e.title} ${e.snippet} ${e.handle ?? ""} ${e.tags} ${e.note} ${e.source} ${e.originLabel} ${e.insertLabel}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
  const statusOrder: Record<string, number> = { important: 0, new: 1, todo: 2, done: 3 };
  const kindOrder: Record<string, number> = { x_post: 0, aggregator: 1, report: 2, manual: 3 };
  const byNewest = (a: InfoEntry, b: InfoEntry) =>
    new Date(b.insertedAt).getTime() - new Date(a.insertedAt).getTime();
  switch (cfg.sort) {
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

function groupEntries(entries: InfoEntry[], group: LibConfig["group"]): { label: string; entries: InfoEntry[] }[] {
  if (group === "none") return [{ label: "", entries }];
  const buckets = new Map<string, InfoEntry[]>();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const labelOf = (e: InfoEntry): string => {
    if (group === "handle") return e.handle ? `@${e.handle}` : "没有账号的信息";
    if (group === "source")
      return e.sourceType === "mine" ? "我搜的" : e.sourceType === "claude" ? "Muse 存入的" : "手动加入的";
    const d = new Date(e.insertedAt);
    const day = new Date(d);
    day.setHours(0, 0, 0, 0);
    const diffDays = Math.round((today.getTime() - day.getTime()) / (24 * 3600 * 1000));
    if (diffDays <= 0) return "今天";
    if (diffDays === 1) return "昨天";
    if (diffDays < 7) return "近 7 天";
    if (diffDays < 30) return "近 30 天";
    return "更早";
  };
  for (const e of entries) {
    const label = labelOf(e);
    const arr = buckets.get(label) ?? [];
    arr.push(e);
    buckets.set(label, arr);
  }
  const dateOrder = ["今天", "昨天", "近 7 天", "近 30 天", "更早"];
  const sourceOrder = ["我搜的", "Muse 存入的", "手动加入的"];
  const order = group === "date" ? dateOrder : group === "source" ? sourceOrder : null;
  const groups = [...buckets.entries()].map(([label, list]) => ({ label, entries: list }));
  if (order) groups.sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));
  else groups.sort((a, b) => b.entries.length - a.entries.length);
  return groups;
}

const PRESET_VIEWS: { key: string; label: string; config: Partial<LibConfig> }[] = [
  { key: "preset-all", label: "全部信息", config: {} },
  { key: "preset-new", label: "Muse 新搜集", config: { status: "new", source: "claude" } },
  { key: "preset-claude", label: "Muse存入的", config: { source: "claude" } },
  { key: "preset-important", label: "重要的", config: { status: "important", sort: "important" } },
  { key: "preset-todo", label: "还没看的", config: { status: "todo" } },
  { key: "preset-mine", label: "我搜的", config: { source: "mine" } },
  { key: "preset-xpost", label: "只看 X 原帖", config: { kind: "x_post" } },
  { key: "preset-week", label: "近 7 天", config: { timeRange: "week" } },
];

function InfoLibraryTab(props: {
  data: State;
  config: LibConfig;
  setConfig: (cfg: LibConfig) => void;
  onNotice: (s: string) => void;
  invalidate: () => void;
  onGoResearch: () => void;
  onGoSearch: () => void;
}) {
  const { data, config } = props;
  const [activeViewKey, setActiveViewKey] = useState<string | null>("preset-all");
  const [activeViewName, setActiveViewName] = useState("全部信息");
  const [showFilters, setShowFilters] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [exportFormat, setExportFormat] = useState<ExportFormat>("excel");
  const [exportScope, setExportScope] = useState<"filtered" | "all" | "selected">("filtered");
  const [includeSnippet, setIncludeSnippet] = useState(true);
  const [includeNotes, setIncludeNotes] = useState(true);
  const [includeLinks, setIncludeLinks] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showSaveView, setShowSaveView] = useState(false);
  const [viewName, setViewName] = useState("");
  const [viewNameError, setViewNameError] = useState("");
  const [confirmDeleteViewId, setConfirmDeleteViewId] = useState<number | null>(null);
  const [showManual, setShowManual] = useState(false);
  const [manualUrl, setManualUrl] = useState("");
  const [manualTitle, setManualTitle] = useState("");
  const [manualNote, setManualNote] = useState("");
  const [manualError, setManualError] = useState("");

  const allEntries = useMemo(() => buildEntries(data), [data]);
  const filtered = useMemo(() => filterSortEntries(allEntries, config), [allEntries, config]);
  const groups = useMemo(() => groupEntries(filtered, config.group), [filtered, config.group]);
  const counts = useMemo(
    () => ({
      total: allEntries.length,
      mine: allEntries.filter((e) => e.sourceType === "mine").length,
      claude: allEntries.filter((e) => e.sourceType === "claude").length,
      manual: allEntries.filter((e) => e.sourceType === "manual").length,
      important: allEntries.filter((e) => e.status === "important").length,
      fresh: allEntries.filter((e) => e.status === "new").length,
      claudePending: allEntries.filter((e) => e.sourceType === "claude" && e.confirmStatus === "pending").length,
      claudeSaved: allEntries.filter((e) => e.sourceType === "claude" && e.confirmStatus === "confirmed").length,
    }),
    [allEntries],
  );
  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const e of allEntries) {
      for (const t of e.tags.split(/[,，\s]+/).filter(Boolean)) set.add(t);
    }
    return [...set].slice(0, 24);
  }, [allEntries]);

  const update = (patch: Partial<LibConfig>) => {
    props.setConfig({ ...config, ...patch });
    setActiveViewKey(null);
    setActiveViewName("按当前筛选");
  };
  const applyView = (key: string, name: string, cfg: Partial<LibConfig>) => {
    props.setConfig({ ...DEFAULT_LIB_CONFIG, ...cfg });
    setActiveViewKey(key);
    setActiveViewName(name);
  };

  const saveView = useMutation({
    mutationFn: () => api.createView({ name: viewName.trim(), ...config }),
    onSuccess: (res) => {
      props.onNotice(
        res.alreadyExists
          ? `视图「${viewName.trim()}」已更新，以后点它就按这个方式看。`
          : `视图「${viewName.trim()}」已保存，以后在上面点它就按这个方式看。`,
      );
      setShowSaveView(false);
      setViewName("");
      setViewNameError("");
    },
    onError: () => props.onNotice("保存视图失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const deleteView = useMutation({
    mutationFn: (id: number) => api.deleteView({ id }),
    onSuccess: () => {
      props.onNotice("视图已删除，信息本身都在。");
      setConfirmDeleteViewId(null);
    },
    onError: () => props.onNotice("删除视图失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const addManual = useMutation({
    mutationFn: () =>
      api.addManualItem({ url: manualUrl.trim(), title: manualTitle.trim(), note: manualNote, tags: "" }),
    onSuccess: (res) => {
      props.onNotice(res.message);
      if (res.id > 0) {
        setManualUrl("");
        setManualTitle("");
        setManualNote("");
        setManualError("");
        setShowManual(false);
      } else {
        setManualError(res.message);
      }
    },
    onError: () => props.onNotice("存入「已存信息」失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const bulkDelete = useMutation({
    mutationFn: () => {
      const chosen = allEntries.filter((e) => selected.has(e.key));
      return api.bulkDeleteEntries({
        savedIds: chosen.filter((e) => e.entryType === "saved").map((e) => e.id),
        hitIds: chosen.filter((e) => e.entryType === "hit").map((e) => e.id),
      });
    },
    onSuccess: (res) => {
      props.onNotice(res.message);
      setSelected(new Set());
      setConfirmBulkDelete(false);
    },
    onError: () => props.onNotice("删除失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  const bulkConfirm = useMutation({
    mutationFn: () => {
      const chosen = allEntries.filter((e) => selected.has(e.key));
      return api.bulkConfirmEntries({
        savedIds: chosen.filter((e) => e.entryType === "saved").map((e) => e.id),
        hitIds: chosen.filter((e) => e.entryType === "hit").map((e) => e.id),
      });
    },
    onSuccess: (res) => {
      props.onNotice(res.message);
      setSelected(new Set());
    },
    onError: () => props.onNotice("批量确认留下失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  const confirmAll = useMutation({
    mutationFn: () => api.confirmAllClaude({}),
    onSuccess: (res) => props.onNotice(res.message),
    onError: () => props.onNotice("确认失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);
  const purgeMarked = useMutation({
    mutationFn: () => api.purgeMarkedForDeletion({}),
    onSuccess: (res) => {
      props.onNotice(res.message);
      setConfirmEmptyTrash(false);
    },
    onError: () => props.onNotice("清理失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const restoreMarked = useMutation({
    mutationFn: (m: { entryType: "saved" | "hit"; id: number }) =>
      api.setConfirmStatus({
        entryType: m.entryType,
        id: m.id,
        confirmStatus: m.entryType === "saved" ? "confirmed" : "pending",
      }),
    onSuccess: (res) => props.onNotice(res.ok ? "已恢复，不再待删除。" : res.message),
    onError: () => props.onNotice("恢复失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  const toggleSelect = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const exportList: InfoEntry[] =
    exportScope === "all"
      ? filterSortEntries(allEntries, { ...DEFAULT_LIB_CONFIG, sort: config.sort })
      : exportScope === "selected"
        ? allEntries.filter((e) => selected.has(e.key))
        : filtered;

  const toExportEntries = (list: InfoEntry[]): ExportEntry[] =>
    list.map((e) => ({
      title: e.title,
      url: e.url,
      source: e.source,
      snippet: e.snippet,
      kindLabel: KIND_LABEL[e.kind] ?? e.kind,
      handle: e.handle,
      tags: e.tags,
      statusLabel: STATUS_LABEL[e.status] ?? e.status,
      note: e.note,
      originLabel: e.originLabel,
      insertLabel: e.insertLabel,
      confirmLabel: e.confirmStatus === "confirmed" ? "已确认" : e.confirmStatus === "pending" ? "待确认" : "待删除",
      imageUrl: e.imageUrl,
      videoUrl: e.videoUrl,
      insertedAt: e.insertedAt,
      createdAt: e.createdAt,
    }));

  const doExport = async () => {
    if (exportList.length === 0) {
      props.onNotice("没有可导出的信息，先调整筛选或勾选几条。");
      return;
    }
    setExporting(true);
    try {
      const { filename } = await exportEntries(exportFormat, toExportEntries(exportList), {
        includeSnippet,
        includeNotes,
        includeLinks,
        heading: `Xpert 信息导出 · ${activeViewName}`,
      });
      props.onNotice(`已导出 ${exportList.length} 条为 ${filename}，在下载里找这个文件。`);
    } catch {
      props.onNotice("导出没成功，请换个格式再试一次。");
    } finally {
      setExporting(false);
    }
  };

  const copyAsText = async () => {
    if (exportList.length === 0) {
      props.onNotice("没有可复制的信息，先调整筛选或勾选几条。");
      return;
    }
    try {
      await navigator.clipboard.writeText(
        buildText(toExportEntries(exportList), {
          includeSnippet,
          includeNotes,
          includeLinks,
          heading: `Xpert 信息 · ${activeViewName}`,
        }),
      );
      props.onNotice(`已复制 ${exportList.length} 条为文本，可粘贴到别处。`);
    } catch {
      props.onNotice("复制没成功，请改用上面的导出文件。");
    }
  };

  const selectClass =
    "w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-sm font-medium compact-input";
  const chipClass = (active: boolean) =>
    `rounded-full px-2.5 py-1 text-xs font-semibold compact-btn ${
      active ? "bg-[var(--accent-soft)] text-[var(--accent)]" : "bg-[var(--surface)] text-[var(--dim)] shadow-sm"
    }`;

  return (
    <section className="pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-black">已存信息 · 共 {counts.total} 条</h2>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-expanded={showManual}
            onClick={() => setShowManual(!showManual)}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[13px] font-bold compact-btn"
          >
            <Link2 className="h-4 w-4" aria-hidden="true" /> 手动加入链接
          </button>
          <button
            type="button"
            aria-expanded={showExport}
            onClick={() => setShowExport(!showExport)}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-[var(--accent)] px-2.5 py-1 text-[13px] font-bold compact-btn text-white"
          >
            <Download className="h-4 w-4" aria-hidden="true" /> 导出信息
          </button>
          <button
            type="button"
            aria-label={
              data.confirmCounts.toDelete > 0
                ? `清空垃圾桶，里面有 ${data.confirmCounts.toDelete} 条待删除`
                : "清空垃圾桶，垃圾桶是空的"
            }
            disabled={data.confirmCounts.toDelete === 0 || purgeMarked.isPending}
            onClick={() => setConfirmEmptyTrash(true)}
            className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-red-300 px-2.5 py-1 text-[13px] font-bold compact-btn text-red-600 disabled:opacity-40"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" /> 清空垃圾桶
            <span
              aria-hidden="true"
              className="inline-flex min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[11px] font-black leading-4 text-white"
            >
              {data.confirmCounts.toDelete}
            </span>
          </button>
        </div>
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        存进来的信息都在这里，选个看法按你的方式看；详细说明点小问号。
      </p>
      {confirmEmptyTrash && data.confirmCounts.toDelete > 0 && (
        <div role="alert" className="mt-2 rounded-2xl border border-red-300 bg-[var(--surface)] p-3 shadow-sm">
          <p className="text-sm font-bold leading-snug">
            垃圾桶里有 {data.confirmCounts.toDelete} 条标为不认可/待删除的。清空后立刻真删，不能恢复，确定清空吗？
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={purgeMarked.isPending}
              onClick={() => purgeMarked.mutate()}
              className="inline-flex items-center gap-1 rounded-full bg-red-600 px-3 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              {purgeMarked.isPending ? "清空中…" : "确定清空垃圾桶"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmEmptyTrash(false)}
              className="rounded-full border border-[var(--border)] px-3 py-1 text-[13px] font-bold compact-btn"
            >
              先不清空
            </button>
          </div>
        </div>
      )}

      {/* 来源界面切换：全部 / 我存入的 / AI推荐给我的（Muse 自动存入的） */}
      <div className="mt-3 grid grid-cols-3 gap-1 rounded-2xl bg-[var(--surface)] p-1 shadow-sm" role="group" aria-label="按存入者切换界面">
        {[
          { key: "seg-all", label: `全部信息 ${counts.total}`, active: config.source === "all", cfg: {} as Partial<LibConfig> },
          {
            key: "seg-mine",
            label: `我存入的 ${counts.mine + counts.manual}`,
            active: config.source === "user" || config.source === "mine" || config.source === "manual",
            cfg: { source: "user" } as Partial<LibConfig>,
          },
          {
            key: "seg-ai",
            label: `AI推荐给我的 ${counts.claude}`,
            active: config.source === "claude",
            cfg: { source: "claude" } as Partial<LibConfig>,
          },
        ].map((s) => (
          <button
            key={s.key}
            type="button"
            aria-pressed={s.active}
            aria-label={`打开「${s.label}」界面`}
            onClick={() => applyView(s.key, s.label.replace(/ \d+$/, ""), s.cfg)}
            className={`rounded-xl px-2 py-1.5 text-[13px] font-bold compact-btn ${
              s.active ? "bg-[var(--accent)] text-white" : "text-[var(--dim)]"
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {config.source === "claude" && (
        <div className="mt-2.5 rounded-2xl border border-[var(--accent)] bg-[var(--surface)] p-3 shadow-sm">
          <h3 className="flex items-center gap-2 text-sm font-black">
            <Sparkles className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            AI推荐给我的 · 共 {counts.claude} 条
          </h3>
          <p className="mt-1 text-[13px] leading-snug text-[var(--dim)]">
            其中 {counts.claudePending} 条待确认、{counts.claudeSaved}{" "}
            条已确认：认可点留下，不认可设为删除；详细说明点小问号。
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => applyView("seg-ai", "AI推荐给我的", { source: "claude" })}
              className="rounded-full border border-[var(--border)] px-3 py-1 text-[13px] font-bold compact-btn"
            >
              全部AI推荐
            </button>
            <button
              type="button"
              onClick={() =>
                applyView("seg-ai-pending", "AI推荐 · 待确认", { source: "claude", pendingOnly: true })
              }
              className="rounded-full border border-[var(--border)] px-3 py-1 text-[13px] font-bold compact-btn"
            >
              只看待确认的（{counts.claudePending}）
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectMode(true);
                props.onNotice("已进入勾选模式：每条可勾选，可全选，勾好后点「批量不认可」进垃圾桶，或「批量确认留下」。");
              }}
              className="inline-flex items-center gap-1 rounded-full border border-red-300 px-3 py-1 text-[13px] font-bold compact-btn text-red-600"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> 勾选批量处理（不认可/留下）
            </button>
            {counts.claudePending > 0 && (
              <button
                type="button"
                disabled={confirmAll.isPending}
                onClick={() => confirmAll.mutate()}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-3 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
              >
                <BookmarkCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {confirmAll.isPending ? "确认中…" : `全部认可，留下（${counts.claudePending}）`}
              </button>
            )}
          </div>
          {data.confirmCounts.toDelete > 0 && (
            <div className="mt-2.5 border-t border-[var(--border)] pt-2">
              <p className="text-[13px] font-bold">
                垃圾桶里待删除 {data.confirmCounts.toDelete} 条 · 每天早上自动清空，也可以点上面「清空垃圾桶」马上清
              </p>
              <div className="mt-1.5 space-y-1">
                {data.markedForDeletion.map((m) => (
                  <div key={`${m.entryType}-${m.id}`} className="flex items-center gap-2 text-[13px]">
                    <span className="min-w-0 flex-1 truncate text-[var(--dim)]">
                      {m.title} · {m.insertLabel} · 插入于 {fmtInsertedAt(m.insertedAt)}
                    </span>
                    <button
                      type="button"
                      aria-label={`恢复待删除的「${m.title}」`}
                      disabled={restoreMarked.isPending}
                      onClick={() => restoreMarked.mutate(m)}
                      className="shrink-0 rounded-full border border-[var(--border)] px-2.5 py-0.5 text-xs font-bold compact-btn disabled:opacity-60"
                    >
                      恢复
                    </button>
                  </div>
                ))}
              </div>
              <button
                type="button"
                disabled={purgeMarked.isPending}
                onClick={() => setConfirmEmptyTrash(true)}
                className="mt-2 inline-flex items-center gap-1 rounded-full border border-red-300 px-3 py-1 text-[13px] font-bold compact-btn text-red-600 disabled:opacity-60"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                清空垃圾桶（{data.confirmCounts.toDelete}）
              </button>
            </div>
          )}
        </div>
      )}

      {selectMode && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 rounded-2xl border border-[var(--accent)] bg-[var(--surface)] p-2.5 shadow-sm" role="group" aria-label="批量处理工具栏">
          <span className="text-[13px] font-black">已勾选 {selected.size} 条</span>
          <button
            type="button"
            onClick={() => setSelected(new Set(filtered.map((e) => e.key)))}
            className="rounded-full border border-[var(--border)] px-2.5 py-1 text-[13px] font-bold compact-btn"
          >
            全选看到的（{filtered.length} 条）
          </button>
          <button
            type="button"
            onClick={() => setSelected(new Set())}
            className="rounded-full border border-[var(--border)] px-2.5 py-1 text-[13px] font-bold compact-btn"
          >
            清空勾选
          </button>
          {selected.size > 0 &&
            (confirmBulkDelete ? (
              <>
                <button
                  type="button"
                  disabled={bulkDelete.isPending}
                  onClick={() => bulkDelete.mutate()}
                  className="rounded-full bg-red-600 px-2.5 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
                >
                  {bulkDelete.isPending ? "处理中…" : `确定批量不认可这 ${selected.size} 条（进垃圾桶）`}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmBulkDelete(false)}
                  className="rounded-full border border-[var(--border)] px-2.5 py-1 text-[13px] font-bold compact-btn"
                >
                  先不处理
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={bulkConfirm.isPending}
                  onClick={() => bulkConfirm.mutate()}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-2.5 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
                >
                  <BookmarkCheck className="h-3.5 w-3.5" aria-hidden="true" />
                  {bulkConfirm.isPending ? "确认中…" : `批量确认留下（${selected.size}）`}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmBulkDelete(true)}
                  className="inline-flex items-center gap-1 rounded-full border border-red-300 px-2.5 py-1 text-[13px] font-bold compact-btn text-red-600"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> 批量不认可（{selected.size}）
                </button>
              </>
            ))}
        </div>
      )}

      {/* 总览：点一下就按来源看 */}
      <div className="mt-3 grid grid-cols-4 gap-2 text-center">
        {[
          { label: "我搜的", value: counts.mine, patch: { source: "mine" } as Partial<LibConfig> },
          { label: "Muse存入", value: counts.claude, patch: { source: "claude" } as Partial<LibConfig> },
          { label: "重要的", value: counts.important, patch: { status: "important" } as Partial<LibConfig> },
          { label: "新搜集", value: counts.fresh, patch: { status: "new" } as Partial<LibConfig> },
        ].map((s) => (
          <button
            key={s.label}
            type="button"
            aria-label={`只看${s.label}的信息，共 ${s.value} 条`}
            onClick={() => applyView(`stat-${s.label}`, s.label, s.patch)}
            className="rounded-2xl bg-[var(--surface)] px-2 py-2 shadow-sm"
          >
            <span className="mono block text-xl font-black">{s.value}</span>
            <span className="block text-xs font-semibold text-[var(--dim)]">{s.label}</span>
          </button>
        ))}
      </div>

      {/* 导出面板 */}
      {showExport && (
        <div className="mt-2.5 rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-3 shadow-sm">
          <h3 className="flex items-center gap-2 font-black">
            <Download className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" /> 把信息导出成文档
          </h3>
          <p className="mt-2 text-sm font-bold">导出哪些</p>
          <div className="mt-1 flex flex-wrap gap-2" role="group" aria-label="导出范围">
            <button
              type="button"
              aria-pressed={exportScope === "filtered"}
              onClick={() => setExportScope("filtered")}
              className={chipClass(exportScope === "filtered")}
            >
              当前看到的 {filtered.length} 条
            </button>
            <button
              type="button"
              aria-pressed={exportScope === "all"}
              onClick={() => setExportScope("all")}
              className={chipClass(exportScope === "all")}
            >
              全部 {counts.total} 条
            </button>
            <button
              type="button"
              aria-pressed={exportScope === "selected"}
              onClick={() => {
                setExportScope("selected");
                setSelectMode(true);
              }}
              className={chipClass(exportScope === "selected")}
            >
              我勾选的 {selected.size} 条
            </button>
          </div>
          <p className="mt-3 text-sm font-bold">导出成什么格式</p>
          <div className="mt-1 grid grid-cols-2 gap-2" role="group" aria-label="导出格式">
            {EXPORT_FORMATS.map((f) => (
              <button
                key={f.id}
                type="button"
                aria-pressed={exportFormat === f.id}
                onClick={() => setExportFormat(f.id)}
                className={`rounded-full border px-2.5 py-1.5 text-left compact-btn ${
                  exportFormat === f.id
                    ? "border-[var(--accent)] bg-[var(--bg)]"
                    : "border-[var(--border)] bg-[var(--surface)]"
                }`}
              >
                <span className="flex items-center gap-1.5 text-sm font-black">
                  {exportFormat === f.id && <Check className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />}
                  {f.label}
                </span>
                <span className="mt-0.5 block text-xs text-[var(--dim)]">{f.hint}</span>
              </button>
            ))}
          </div>
          <p className="mt-3 text-sm font-bold">文档里包含</p>
          <div className="mt-1 flex flex-wrap gap-x-5 gap-y-2">
            {[
              { label: "摘要", value: includeSnippet, set: setIncludeSnippet },
              { label: "标签和备注", value: includeNotes, set: setIncludeNotes },
              { label: "原文链接", value: includeLinks, set: setIncludeLinks },
            ].map((opt) => (
              <label key={opt.label} className="flex items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  aria-label={`导出文档包含${opt.label}`}
                  checked={opt.value}
                  onChange={(e) => opt.set(e.target.checked)}
                  className="h-5 w-5 accent-[#1d9bf0]"
                />
                {opt.label}
              </label>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={exporting || exportList.length === 0}
              onClick={doExport}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-bold compact-btn text-white disabled:opacity-50"
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              {exporting
                ? "正在生成文档…"
                : `导出这 ${exportList.length} 条为 ${EXPORT_FORMATS.find((f) => f.id === exportFormat)?.label ?? ""}`}
            </button>
            <button
              type="button"
              disabled={exportList.length === 0}
              onClick={copyAsText}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] px-3 py-1 text-[13px] font-bold compact-btn disabled:opacity-50"
            >
              <Copy className="h-4 w-4" aria-hidden="true" /> 复制为文本
            </button>
          </div>
          {exportScope === "selected" && selected.size === 0 && (
            <p className="mt-2 text-sm text-[var(--dim)]">先在下面的信息前面打勾，勾好再导出。</p>
          )}
        </div>
      )}

      {/* 手动加入 */}
      {showManual && (
        <form
          className="mt-2.5 rounded-2xl bg-[var(--surface)] p-3 shadow-sm"
          onSubmit={(e) => {
            e.preventDefault();
            if (!manualUrl.trim()) {
              setManualError("先粘贴要加入的链接。");
              return;
            }
            addManual.mutate();
          }}
        >
          <h3 className="flex items-center gap-2 font-black">
            <Link2 className="h-4 w-4" aria-hidden="true" /> 手动加入一条
          </h3>
          <p className="mt-1 text-sm text-[var(--dim)]">把 X 帖子或账号链接粘贴进来，自动认出 @账号。</p>
          <input
            {...FIELDS.addManualItem.url}
            aria-label="要存入已存信息的链接"
            value={manualUrl}
            onChange={(e) => setManualUrl(e.target.value)}
            placeholder="如 https://x.com/OpenAI/status/…"
            className="mono mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm outline-none compact-input"
          />
          <input
            {...FIELDS.addManualItem.title}
            aria-label="标题（可不填）"
            value={manualTitle}
            onChange={(e) => setManualTitle(e.target.value)}
            placeholder="标题（可不填，自动生成）"
            className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm outline-none compact-input"
          />
          <input
            {...FIELDS.addManualItem.note}
            aria-label="备注（可不填）"
            value={manualNote}
            onChange={(e) => setManualNote(e.target.value)}
            placeholder="备注：为什么存这条（可不填）"
            className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm outline-none compact-input"
          />
          {manualError && (
            <p role="alert" className="mt-2 text-sm font-medium text-red-600">
              {manualError}
            </p>
          )}
          <button
            type="submit"
            disabled={addManual.isPending}
            className="mt-2 rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-bold compact-btn text-white disabled:opacity-60"
          >
            {addManual.isPending ? "存入中…" : "存入已存信息"}
          </button>
        </form>
      )}

      {/* 我的视图 */}
      <h3 className="mt-3.5 text-sm font-black text-[var(--dim)]">按我的方式看</h3>
      <div className="mt-2 flex flex-wrap gap-2">
        {PRESET_VIEWS.map((v) => (
          <button
            key={v.key}
            type="button"
            aria-pressed={activeViewKey === v.key}
            onClick={() => applyView(v.key, v.label, v.config)}
            className={chipClass(activeViewKey === v.key)}
          >
            {v.label}
          </button>
        ))}
        {data.views.map((v) => {
          let cfg: Partial<LibConfig> = {};
          try {
            cfg = JSON.parse(v.config) as Partial<LibConfig>;
          } catch {
            cfg = {};
          }
          const key = `view-${v.id}`;
          return (
            <span key={v.id} className="inline-flex items-center">
              <button
                type="button"
                aria-pressed={activeViewKey === key}
                onClick={() => applyView(key, v.name, cfg)}
                className={`${chipClass(activeViewKey === key)} ${
                  activeViewKey === key ? "" : "text-[var(--accent)]"
                }`}
              >
                ★ {v.name}
              </button>
              {confirmDeleteViewId === v.id ? (
                <span className="ml-1 inline-flex items-center gap-1">
                  <button
                    type="button"
                    disabled={deleteView.isPending}
                    onClick={() => deleteView.mutate(v.id)}
                    className="rounded-lg bg-red-600 px-2.5 py-1 text-xs font-bold text-white disabled:opacity-60"
                  >
                    确定删视图
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteViewId(null)}
                    className="rounded-lg bg-[var(--surface)] px-2.5 py-1 text-xs font-bold shadow-sm"
                  >
                    先不删
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  aria-label={`删除视图「${v.name}」`}
                  onClick={() => setConfirmDeleteViewId(v.id)}
                  className="ml-0.5 flex h-7 w-7 items-center justify-center rounded-lg text-[var(--dim)]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </span>
          );
        })}
      </div>
      <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
        也可以跟 Muse 说你想怎么看，它会帮你存成视图。
      </p>

      {/* 查找 + 筛选排序 */}
      <div className="mt-4 flex gap-2">
        <input
          {...FIELDS.createView.keyword}
          aria-label="在已存信息里查找"
          value={config.keyword}
          onChange={(e) => update({ keyword: e.target.value })}
          placeholder="在已存信息里查找：标题、@账号、标签、备注…"
          className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm outline-none compact-input"
        />
        <button
          type="button"
          aria-expanded={showFilters}
          onClick={() => setShowFilters(!showFilters)}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[13px] font-bold compact-btn"
        >
          <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
          {showFilters ? "收起筛选" : "筛选排序"}
        </button>
      </div>

      {showFilters && (
        <div className="mt-3 rounded-2xl bg-[var(--surface)] p-3 shadow-sm">
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs font-black text-[var(--dim)]">来源</span>
              <select
                aria-label="按来源筛选"
                value={config.source}
                onChange={(e) => update({ source: e.target.value as LibConfig["source"] })}
                className={`${selectClass} mt-1`}
              >
                <option value="all">全部来源</option>
                <option value="user">我存入的（搜索+手动）</option>
                <option value="mine">我手动搜索存入的</option>
                <option value="claude">Muse 存入的（含离线推荐）</option>
                <option value="manual">手动加入的</option>
              </select>
            </label>
            <label className="block">
              <span className="text-xs font-black text-[var(--dim)]">类型</span>
              <select
                aria-label="按类型筛选"
                value={config.kind}
                onChange={(e) => update({ kind: e.target.value as LibConfig["kind"] })}
                className={`${selectClass} mt-1`}
              >
                <option value="all">全部类型</option>
                <option value="x_post">X 原帖</option>
                <option value="aggregator">帖子聚合</option>
                <option value="report">相关报道</option>
                <option value="manual">手动加入</option>
              </select>
            </label>
            <label className="block">
              <span className="text-xs font-black text-[var(--dim)]">状态</span>
              <select
                aria-label="按状态筛选"
                value={config.status}
                onChange={(e) => update({ status: e.target.value as LibConfig["status"] })}
                className={`${selectClass} mt-1`}
              >
                <option value="all">全部状态</option>
                <option value="new">新搜集</option>
                <option value="todo">待看</option>
                <option value="important">重要</option>
                <option value="done">已研究</option>
              </select>
            </label>
            <label className="block">
              <span className="text-xs font-black text-[var(--dim)]">加入时间</span>
              <select
                aria-label="按加入时间筛选"
                value={config.timeRange}
                onChange={(e) => update({ timeRange: e.target.value as LibConfig["timeRange"] })}
                className={`${selectClass} mt-1`}
              >
                <option value="all">全部时间</option>
                <option value="today">今天</option>
                <option value="week">近 7 天</option>
                <option value="month">近 30 天</option>
              </select>
            </label>
            <label className="block">
              <span className="text-xs font-black text-[var(--dim)]">排序</span>
              <select
                aria-label="排序方式"
                value={config.sort}
                onChange={(e) => update({ sort: e.target.value as LibConfig["sort"] })}
                className={`${selectClass} mt-1`}
              >
                <option value="newest">最新加入在前</option>
                <option value="oldest">最早加入在前</option>
                <option value="important">重要优先</option>
                <option value="handle">按 @账号</option>
                <option value="kind">按类型（原帖在前）</option>
              </select>
            </label>
            <label className="block">
              <span className="text-xs font-black text-[var(--dim)]">分组</span>
              <select
                aria-label="分组方式"
                value={config.group}
                onChange={(e) => update({ group: e.target.value as LibConfig["group"] })}
                className={`${selectClass} mt-1`}
              >
                <option value="none">不分组</option>
                <option value="date">按日期分组</option>
                <option value="handle">按 @账号分组</option>
                <option value="source">按来源分组</option>
              </select>
            </label>
          </div>

          {allTags.length > 0 && (
            <div className="mt-3">
              <p className="text-xs font-black text-[var(--dim)]">标签</p>
              <div className="mt-1 flex flex-wrap gap-2">
                <button
                  type="button"
                  aria-pressed={config.tag === ""}
                  onClick={() => update({ tag: "" })}
                  className={chipClass(config.tag === "")}
                >
                  全部标签
                </button>
                {allTags.map((t) => (
                  <button
                    key={t}
                    type="button"
                    aria-pressed={config.tag === t}
                    onClick={() => update({ tag: config.tag === t ? "" : t })}
                    className={chipClass(config.tag === t)}
                  >
                    #{t}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[var(--border)] pt-2">
            <span className="text-xs font-black text-[var(--dim)]">显示</span>
            <button
              type="button"
              aria-pressed={config.density === "detail"}
              onClick={() => update({ density: "detail" })}
              className={`inline-flex items-center gap-1.5 ${chipClass(config.density === "detail")}`}
            >
              <LayoutList className="h-4 w-4" aria-hidden="true" /> 详细卡片
            </button>
            <button
              type="button"
              aria-pressed={config.density === "compact"}
              onClick={() => update({ density: "compact" })}
              className={`inline-flex items-center gap-1.5 ${chipClass(config.density === "compact")}`}
            >
              <List className="h-4 w-4" aria-hidden="true" /> 紧凑列表
            </button>
            <button
              type="button"
              onClick={() => applyView("preset-all", "全部信息", {})}
              className="rounded-full px-2.5 py-1 text-[13px] font-bold compact-btn text-[var(--accent)]"
            >
              清除全部筛选
            </button>
          </div>

          <div className="mt-3 border-t border-[var(--border)] pt-2">
            {showSaveView ? (
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!viewName.trim()) {
                    setViewNameError("给这个看法起个名字，如「重要的 AI 信息」。");
                    return;
                  }
                  saveView.mutate();
                }}
              >
                <input
                  {...FIELDS.createView.name}
                  aria-label="视图名字"
                  value={viewName}
                  onChange={(e) => setViewName(e.target.value)}
                  placeholder="视图名字，如：重要的 AI 信息"
                  className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm outline-none compact-input"
                />
                <button
                  type="submit"
                  disabled={saveView.isPending}
                  className="shrink-0 rounded-full bg-[var(--accent)] px-3 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
                >
                  {saveView.isPending ? "保存中…" : "保存这个视图"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowSaveView(false)}
                  className="shrink-0 rounded-full border border-[var(--border)] px-3 py-1 text-[13px] font-bold compact-btn"
                >
                  先不存
                </button>
                {viewNameError && (
                  <p role="alert" className="w-full text-sm font-medium text-red-600">
                    {viewNameError}
                  </p>
                )}
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setShowSaveView(true)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3 py-1 text-[13px] font-bold compact-btn text-white"
              >
                <Star className="h-4 w-4" aria-hidden="true" /> 把当前看法保存为我的视图
              </button>
            )}
          </div>
        </div>
      )}

      {/* 结果 */}
      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-bold">
          {config.source === "claude" && config.pendingOnly
            ? "AI推荐 · 待确认"
            : config.source === "claude"
              ? "AI推荐给我的"
              : activeViewName}{" "}
          · {filtered.length} 条
          {filtered.length !== counts.total && <span className="font-medium text-[var(--dim)]">（共 {counts.total} 条）</span>}
        </p>
        <div className="flex items-center gap-2">
          {selectMode && (
            <>
              <button
                type="button"
                onClick={() => setSelected(new Set(filtered.map((e) => e.key)))}
                className="rounded-xl bg-[var(--surface)] px-3 py-1.5 text-sm font-bold shadow-sm"
              >
                全选看到的（{filtered.length} 条）
              </button>
              <button
                type="button"
                onClick={() => setSelected(new Set())}
                className="rounded-xl bg-[var(--surface)] px-3 py-1.5 text-sm font-bold shadow-sm"
              >
                清空勾选
              </button>
              {selected.size > 0 &&
                (confirmBulkDelete ? (
                  <>
                    <button
                      type="button"
                      disabled={bulkDelete.isPending}
                      onClick={() => bulkDelete.mutate()}
                      className="rounded-xl bg-red-600 px-3 py-1.5 text-sm font-bold text-white disabled:opacity-60"
                    >
                      {bulkDelete.isPending ? "处理中…" : `确定批量不认可这 ${selected.size} 条（进垃圾桶）`}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmBulkDelete(false)}
                      className="rounded-xl bg-[var(--surface)] px-3 py-1.5 text-sm font-bold shadow-sm"
                    >
                      先不处理
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={bulkConfirm.isPending}
                      onClick={() => bulkConfirm.mutate()}
                      className="inline-flex items-center gap-1 rounded-xl bg-[var(--accent)] px-3 py-1.5 text-sm font-bold text-white disabled:opacity-60"
                    >
                      <BookmarkCheck className="h-4 w-4" aria-hidden="true" />
                      {bulkConfirm.isPending ? "确认中…" : `批量确认留下（${selected.size}）`}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmBulkDelete(true)}
                      className="inline-flex items-center gap-1 rounded-xl border border-red-300 bg-[var(--surface)] px-3 py-1.5 text-sm font-bold text-red-600"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" /> 批量不认可（{selected.size}）
                    </button>
                  </>
                ))}
            </>
          )}
          <button
            type="button"
            aria-pressed={selectMode}
            onClick={() => setSelectMode(!selectMode)}
            className={chipClass(selectMode)}
          >
            {selectMode ? `勾选中（${selected.size}）` : "勾选批量处理"}
          </button>
        </div>
      </div>

      {counts.total === 0 ? (
        <div className="mt-2.5 rounded-2xl bg-[var(--surface)] p-4 text-center shadow-sm">
          <Bookmark className="mx-auto h-8 w-8 text-[var(--dim)]" aria-hidden="true" />
          <p className="mt-2 font-bold">还没有已存信息</p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            去「搜索」搜到有用的加入进来，或在「研究方向」页录下兴趣点话题，让 Muse 在你休息时慢慢搜集。
          </p>
          <button type="button" onClick={props.onGoSearch} className="mt-3 font-bold text-[var(--accent)]">
            先去搜索 →
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="mt-2.5 rounded-2xl bg-[var(--surface)] p-4 text-center shadow-sm">
          <p className="font-bold">按这个看法没有信息</p>
          <p className="mt-1 text-sm text-[var(--dim)]">换个视图，或清除筛选看全部。</p>
          <button
            type="button"
            onClick={() => applyView("preset-all", "全部信息", {})}
            className="mt-3 font-bold text-[var(--accent)]"
          >
            看全部信息
          </button>
        </div>
      ) : (
        groups.map((group) => (
          <div key={group.label || "all"}>
            {group.label && (
              <h3 className="mt-3.5 flex items-baseline gap-2 text-base font-black">
                {group.label}
                <span className="mono text-sm font-semibold text-[var(--accent)]">{group.entries.length}</span>
              </h3>
            )}
            <div className={config.density === "compact" ? "mt-3 space-y-2" : "mt-3 space-y-2"}>
              {group.entries.map((entry) => (
                <div key={entry.key} className="flex items-start gap-2">
                  {selectMode && (
                    <label className="mt-4 flex shrink-0 items-center" aria-label={`勾选「${entry.title}」用于批量处理`}>
                      <input
                        type="checkbox"
                        checked={selected.has(entry.key)}
                        onChange={() => toggleSelect(entry.key)}
                        className="h-6 w-6 accent-[#1d9bf0]"
                      />
                    </label>
                  )}
                  <div className="min-w-0 flex-1">
                    {config.density === "compact" ? (
                      <CompactRow entry={entry} onNotice={props.onNotice} invalidate={props.invalidate} />
                    ) : entry.entryType === "hit" && entry.hit ? (
                      <HitCard hit={entry.hit} onNotice={props.onNotice} invalidate={props.invalidate} />
                    ) : entry.savedItem ? (
                      <SavedCard
                        item={entry.savedItem}
                        topics={data.topics}
                        onNotice={props.onNotice}
                        invalidate={props.invalidate}
                        onGoResearch={props.onGoResearch}
                      />
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </section>
  );
}

function CompactRow(props: { entry: InfoEntry; onNotice: (s: string) => void; invalidate: () => void }) {
  const { entry } = props;
  const toggleImportant = useMutation({
    mutationFn: () =>
      api.updateItem({ id: entry.id, status: entry.status === "important" ? "todo" : "important" }),
    onSuccess: () =>
      props.onNotice(entry.status === "important" ? "已取消重要标记。" : "已标为重要。"),
    onError: () => props.onNotice("标记失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const saveHit = useMutation({
    mutationFn: () => api.saveHit({ id: entry.id }),
    onSuccess: (res) => props.onNotice(res.message),
    onError: () => props.onNotice("收藏失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const dismissHit = useMutation({
    mutationFn: () => api.dismissHit({ id: entry.id }),
    onSuccess: () =>
      props.onNotice("已把这条AI推荐设为待删除，不再显示；定期清理后同一链接不会再被推荐存入，清理前可在「AI推荐给我的」里恢复。"),
    onError: () => props.onNotice("删除失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deleteSaved = useMutation({
    mutationFn: () => api.deleteItem({ id: entry.id }),
    onSuccess: () => props.onNotice("已设为待删除，不再显示；定期清理任务会真正删掉，清理前可在「AI推荐给我的」里恢复。"),
    onError: () => props.onNotice("删除失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  return (
    <div className="rounded-xl bg-[var(--surface)] px-3 py-2 shadow-sm">
      <div className="flex items-start gap-2">
        <MediaThumb
          title={entry.title}
          url={entry.url}
          imageUrl={entry.imageUrl}
          videoUrl={entry.videoUrl}
          videoPosterUrl={entry.videoPosterUrl}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <ScoreBadge
              relevance={entry.relevance}
              fitScore={entry.fitScore}
              freshnessScore={entry.freshnessScore}
              heatScore={entry.heatScore}
              compact
            />
            <a href={entry.url} target="_blank" rel="noreferrer" className="min-w-0 truncate font-bold leading-snug">
              {entry.title}
            </a>
          </div>
          <p className="mt-0.5 truncate text-xs text-[var(--dim)]">
            {entry.handle ? `@${entry.handle} · ` : ""}
            {KIND_LABEL[entry.kind] ?? entry.kind} · {STATUS_LABEL[entry.status] ?? entry.status} ·{" "}
            {entry.originLabel} · {entry.insertLabel} · 插入于 {fmtInsertedAt(entry.insertedAt)} ·{" "}
            {entry.confirmStatus === "confirmed" ? "已确认，留在已存信息里" : entry.confirmStatus === "pending" ? "待确认是否留下" : "待删除，定期清理"}
          </p>
        </div>
        {entry.entryType === "saved" ? (
          <>
          {entry.insertedBy === "muse" && (
            <button
              type="button"
              aria-label={
                confirmDelete
                  ? `确定删除AI推荐「${entry.title}」`
                  : `不认可，删除AI推荐「${entry.title}」`
              }
              disabled={deleteSaved.isPending}
              onClick={() => (confirmDelete ? deleteSaved.mutate() : setConfirmDelete(true))}
              className={`flex h-9 shrink-0 items-center justify-center rounded-xl px-2 text-xs font-bold disabled:opacity-60 ${
                confirmDelete ? "bg-red-600 text-white" : "bg-[var(--bg)] text-red-600"
              }`}
            >
              {confirmDelete ? "确定删除" : <Trash2 className="h-4 w-4" aria-hidden="true" />}
            </button>
          )}
          <button
            type="button"
            aria-label={entry.status === "important" ? `取消「${entry.title}」的重要标记` : `把「${entry.title}」标为重要`}
            aria-pressed={entry.status === "important"}
            disabled={toggleImportant.isPending}
            onClick={() => toggleImportant.mutate()}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
              entry.status === "important" ? "bg-[var(--amber)] text-white" : "bg-[var(--bg)] text-[var(--dim)]"
            }`}
          >
            <Star className="h-4 w-4" aria-hidden="true" />
          </button>
          </>
        ) : (
          <>
            <button
              type="button"
              aria-label={`收藏「${entry.title}」`}
              disabled={saveHit.isPending}
              onClick={() => saveHit.mutate()}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent)] text-white disabled:opacity-60"
            >
              <Bookmark className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label={`不认可，删除AI推荐「${entry.title}」`}
              disabled={dismissHit.isPending}
              onClick={() => dismissHit.mutate()}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--bg)] text-[var(--dim)] disabled:opacity-60"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function SavedCard(props: {
  item: SavedItem;
  topics: Topic[];
  onNotice: (s: string) => void;
  invalidate: () => void;
  onGoResearch: () => void;
}) {
  const { item } = props;
  const [open, setOpen] = useState(false);
  const [tags, setTags] = useState(item.tags);
  const [note, setNote] = useState(item.note);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [topicId, setTopicId] = useState<string>("");

  const update = useMutation({
    mutationFn: (args: { status?: "todo" | "important" | "done"; tags?: string; note?: string }) =>
      api.updateItem({ id: item.id, ...args }),
    onSuccess: () => props.onNotice("已保存。"),
    onError: (error) =>
      props.onNotice(
        `保存失败${error instanceof Error && error.message ? `：${error.message}` : "，请再试一次。"}`,
      ),
    onSettled: props.invalidate,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteItem({ id: item.id }),
    onSuccess: () => props.onNotice("已设为待删除，不再显示；定期清理任务会真正删掉，清理前可在「AI推荐给我的」里恢复。"),
    onError: () => props.onNotice("删除失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const confirm = useMutation({
    mutationFn: () => api.confirmItem({ id: item.id }),
    onSuccess: () => props.onNotice("已确认，这条留在已存信息里。"),
    onError: () => props.onNotice("确认失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const attach = useMutation({
    mutationFn: (tid: number) => api.attachItem({ topicId: tid, itemId: item.id }),
    onSuccess: () => props.onNotice("已挂到研究主题，去「信息发掘」里看。"),
    onError: () => props.onNotice("挂载失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  return (
    <li className="rounded-2xl bg-[var(--surface)] p-3 shadow-sm">
      <div className="flex items-start gap-3">
        <AvatarBlock handle={item.handle} source={item.source} small />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {item.handle && <span className="mono text-sm font-bold">@{item.handle}</span>}
            <KindBadge kind={item.kind} />
            <span
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-bold ${
                item.status === "important"
                  ? "bg-[var(--amber)] text-white"
                  : item.status === "done"
                    ? "bg-emerald-600 text-white"
                    : "bg-[var(--bg)] text-[var(--dim)]"
              }`}
            >
              {item.status === "important" && <Star className="h-3 w-3" aria-hidden="true" />}
              {STATUS_LABEL[item.status]}
            </span>
            <InsertBadge insertedBy={item.insertedBy} />
            <ScoreBadge fitScore={item.fitScore} freshnessScore={item.freshnessScore} heatScore={item.heatScore} />
            <span className="text-xs text-[var(--dim)]">
              {INSERT_SOURCE_LABEL[item.insertSource] ?? "来源未记录"} · 插入于 {fmtInsertedAt(item.insertedAt)} ·{" "}
              {item.confirmStatus === "pending"
                ? "待确认是否留在已存信息里"
                : item.confirmStatus === "to_delete"
                  ? "待删除，定期清理"
                  : "已确认，留在已存信息里"}
            </span>
          </div>
          <a href={item.url} target="_blank" rel="noreferrer" className="mt-1 block font-bold leading-snug">
            {item.title}
          </a>
          {item.snippet && <p className="mt-1 text-[13px] leading-snug text-[var(--dim)]">{item.snippet}</p>}
          <MediaBlock
            title={item.title}
            url={item.url}
            imageUrl={item.imageUrl}
            videoUrl={item.videoUrl}
            videoPosterUrl={item.videoPosterUrl}
          />
          {item.tags && (
            <p className="mt-1 text-sm font-semibold text-[var(--accent)]">
              {item.tags.split(/[,，\s]+/).filter(Boolean).map((t) => `#${t}`).join(" ")}
            </p>
          )}
          {item.note && <p className="mt-1 text-sm">备注：{item.note}</p>}
          {item.originQuery && <p className="mt-1 text-xs text-[var(--dim)]">来自搜索「{item.originQuery}」</p>}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap gap-1.5 border-t border-[var(--border)] pt-2">
        <a
          href={item.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] px-3.5 py-2 text-sm font-bold"
        >
          <ExternalLink className="h-4 w-4" aria-hidden="true" /> 打开原文
        </a>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="rounded-xl border border-[var(--border)] px-3.5 py-2 text-sm font-bold"
        >
          {open ? "收起管理" : "管理这条收藏"}
        </button>
        {item.insertedBy === "muse" && item.confirmStatus === "pending" && (
          <button
            type="button"
            aria-label={`认可AI推荐「${item.title}」，确认留在已存信息里`}
            disabled={confirm.isPending}
            onClick={() => confirm.mutate()}
            className="inline-flex items-center gap-1 rounded-full bg-[var(--accent)] px-3 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
          >
            <BookmarkCheck className="h-3.5 w-3.5" aria-hidden="true" />
            {confirm.isPending ? "确认中…" : "认可，留在已存信息里"}
          </button>
        )}
        {item.insertedBy === "muse" &&
          (confirmDelete ? (
            <>
              <span className="self-center text-[13px] font-bold">不认可这条AI推荐？删掉后不再留在已存信息里。</span>
              <button
                type="button"
                disabled={remove.isPending}
                onClick={() => remove.mutate()}
                className="rounded-full bg-red-600 px-3 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
              >
                {remove.isPending ? "删除中…" : "确定删除"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-full border border-[var(--border)] px-3 py-1 text-[13px] font-bold compact-btn"
              >
                先不删
              </button>
            </>
          ) : (
            <button
              type="button"
              aria-label={`不认可，删除AI推荐「${item.title}」`}
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1 rounded-full border border-red-300 px-3 py-1 text-[13px] font-bold compact-btn text-red-600"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> 不认可，删除这条
            </button>
          ))}
      </div>

      {open && (
        <div className="mt-3 space-y-2 rounded-xl bg-[var(--bg)] p-2.5">
          <div>
            <p className="text-sm font-bold">状态</p>
            <div className="mt-1 flex flex-wrap gap-2" role="group" aria-label={`设置「${item.title}」的状态`}>
              {(["todo", "important", "done"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={item.status === s}
                  disabled={update.isPending}
                  onClick={() => update.mutate({ status: s })}
                  className={`rounded-full px-2.5 py-1 text-xs font-semibold compact-btn ${
                    item.status === s ? "bg-[var(--accent-soft)] text-[var(--accent)]" : "bg-[var(--surface)] text-[var(--dim)]"
                  }`}
                >
                  {STATUS_LABEL[s]}
                </button>
              ))}
            </div>
          </div>
          <label className="block">
            <span className="text-sm font-bold">标签（空格分隔）</span>
            <input
              {...FIELDS.updateItem.tags}
              aria-label={`「${item.title}」的标签`}
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="如 AI 机器人 待核实"
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm outline-none compact-input"
            />
          </label>
          <label className="block">
            <span className="text-sm font-bold">备注</span>
            <textarea
              {...FIELDS.updateItem.note}
              aria-label={`「${item.title}」的备注`}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              placeholder="为什么存这条、有什么判断…"
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm outline-none compact-input"
            />
          </label>
          <button
            type="button"
            disabled={update.isPending}
            onClick={() => update.mutate({ tags, note })}
            className="rounded-full bg-[var(--accent)] px-5 py-2 font-bold text-white disabled:opacity-60"
          >
            保存标签和备注
          </button>

          <div className="border-t border-[var(--border)] pt-2">
            <p className="text-sm font-bold">挂到研究主题</p>
            {props.topics.length === 0 ? (
              <button type="button" onClick={props.onGoResearch} className="mt-1 text-sm font-bold text-[var(--accent)]">
                还没有研究主题，去新建一个 →
              </button>
            ) : (
              <div className="mt-1 flex gap-2">
                <select
                  aria-label="选择要挂到的研究主题"
                  value={topicId}
                  onChange={(e) => setTopicId(e.target.value)}
                  className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-sm compact-input"
                >
                  <option value="">选择研究主题…</option>
                  {props.topics.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!topicId || attach.isPending}
                  onClick={() => topicId && attach.mutate(Number(topicId))}
                  className="shrink-0 rounded-full bg-[var(--accent)] px-3 py-1.5 text-sm font-bold compact-btn text-white disabled:opacity-50"
                >
                  挂上去
                </button>
              </div>
            )}
          </div>

          <div className="border-t border-[var(--border)] pt-2">
            {confirmDelete ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold">确定删除这条收藏？</span>
                <button
                  type="button"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate()}
                  className="rounded-full bg-red-600 px-3 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
                >
                  确定删除
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[13px] font-bold compact-btn"
                >
                  先不删
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-red-300 px-3 py-1 text-[13px] font-bold compact-btn text-red-600"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" /> 删除这条收藏
              </button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

/* ---------------- 信息发掘：提取、精炼、研究、分析 ---------------- */

function ResearchTab(props: {
  data: State;
  onNotice: (s: string) => void;
  invalidate: () => void;
  onGoSearch: () => void;
}) {
  const { data } = props;
  const [title, setTitle] = useState("");
  const [question, setQuestion] = useState("");
  const [titleError, setTitleError] = useState("");
  const [refineScope, setRefineScope] = useState<"important" | "new" | "todo" | "all">("important");
  const [refined, setRefined] = useState<{ scopeLabel: string; text: string; entries: InfoEntry[] } | null>(null);

  const create = useMutation({
    mutationFn: () => api.createTopic({ title: title.trim(), question: question.trim() }),
    onSuccess: () => {
      props.onNotice("研究主题已建好，把信息挂进来就能生成简报。");
      setTitle("");
      setQuestion("");
      setTitleError("");
    },
    onError: () => props.onNotice("新建研究主题失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  const allEntries = useMemo(() => buildEntries(data), [data]);
  const refineScopes: { id: typeof refineScope; label: string; count: number }[] = [
    { id: "important", label: "重要的信息", count: allEntries.filter((e) => e.status === "important").length },
    { id: "new", label: "Muse 新搜集", count: allEntries.filter((e) => e.status === "new").length },
    { id: "todo", label: "还没看的", count: allEntries.filter((e) => e.status === "todo").length },
    { id: "all", label: "全部已存信息", count: allEntries.length },
  ];
  const refineEntries = filterSortEntries(
    allEntries,
    refineScope === "all"
      ? DEFAULT_LIB_CONFIG
      : { ...DEFAULT_LIB_CONFIG, status: refineScope },
  ).slice(0, 15);
  const refineScopeLabel = refineScopes.find((s) => s.id === refineScope)?.label ?? "信息";

  const refine = useMutation({
    mutationFn: () =>
      api.analyzeResults({
        query: refineScopeLabel,
        results: refineEntries.map((e) => ({
          title: e.title,
          url: e.url,
          source: e.source,
          snippet: e.snippet,
          kind: e.kind as "x_post" | "aggregator" | "report" | "manual",
          handle: e.handle,
        })),
      }),
    onSuccess: (res) => {
      setRefined({ scopeLabel: refineScopeLabel, text: res.analysis, entries: refineEntries });
      props.onNotice(res.message);
    },
    onError: () => props.onNotice("提取精炼失败，请再试一次。"),
  });
  const saveRefined = useMutation({
    mutationFn: () =>
      api.saveAnalysisAsTopic({
        title: `信息发掘：${refined?.scopeLabel ?? ""}精炼`,
        brief: refined?.text ?? "",
        originQuery: refined?.scopeLabel ?? "",
        insertSource: "muse_refine" as const,
        items: (refined?.entries ?? []).map((e) => ({
          title: e.title,
          url: e.url,
          source: e.source,
          snippet: e.snippet,
          kind: e.kind as "x_post" | "aggregator" | "report" | "manual",
          handle: e.handle,
          publishedLabel: "",
        })),
      }),
    onSuccess: (res) => props.onNotice(`已存为研究主题，新存入 ${res.savedCount} 条到「已存信息」，在下面继续研究。`),
    onError: () => props.onNotice("存为研究主题失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  return (
    <section className="pt-3">
      <h2 className="text-base font-black">信息发掘</h2>
      <p className="mt-1 text-[13px] leading-snug text-[var(--dim)]">
        对已存信息做提取、精炼、研究、分析；详细说明点小问号。
      </p>

      <div className="mt-2.5 rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-3 shadow-sm">
        <h3 className="flex items-center gap-2 font-black">
          <Sparkles className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" /> 提取精炼一批信息
        </h3>
        <p className="mt-1 text-sm text-[var(--dim)]">选一批信息，提炼关键信号、谁在发声、不同说法和下一步该查什么。</p>
        <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="选择要提取精炼的信息范围">
          {refineScopes.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={refineScope === s.id}
              onClick={() => setRefineScope(s.id)}
              className={`rounded-full px-2.5 py-1 text-xs font-semibold compact-btn ${
                refineScope === s.id
                  ? "bg-[var(--accent)] text-white"
                  : "bg-[var(--bg)] text-[var(--dim)]"
              }`}
            >
              {s.label} {s.count}
            </button>
          ))}
        </div>
        <button
          type="button"
          disabled={refine.isPending || refineEntries.length === 0}
          onClick={() => refine.mutate()}
          className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-bold compact-btn text-white disabled:opacity-50"
        >
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          {refine.isPending
            ? "正在提取精炼…"
            : refineEntries.length === 0
              ? "这一批还没有信息"
              : `提取精炼这 ${refineEntries.length} 条`}
        </button>
        {refined && (
          <div className="mt-4 border-t border-[var(--border)] pt-2">
            <h4 className="font-black">「{refined.scopeLabel}」精炼结果</h4>
            <div className="mt-2">
              <Markdownish text={refined.text} />
            </div>
            <button
              type="button"
              disabled={saveRefined.isPending}
              onClick={() => saveRefined.mutate()}
              className="mt-2 rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-bold compact-btn text-white disabled:opacity-60"
            >
              {saveRefined.isPending ? "保存中…" : "存为研究主题继续研究"}
            </button>
          </div>
        )}
      </div>

      <h3 className="mt-7 text-base font-black">研究主题 · {data.topics.length} 个</h3>
      <form
        className="mt-3 rounded-2xl bg-[var(--surface)] p-3 shadow-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) {
            setTitleError("给研究主题起个名字。");
            return;
          }
          create.mutate();
        }}
      >
        <h3 className="flex items-center gap-2 font-black">
          <FlaskConical className="h-4 w-4" aria-hidden="true" /> 新建研究主题
        </h3>
        <input
          {...FIELDS.createTopic.title}
          aria-label="研究主题名字"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="如：OpenAI 新模型到底强在哪"
          className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm outline-none compact-input"
        />
        <input
          {...FIELDS.createTopic.question}
          aria-label="想弄明白的问题（可不填）"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="想弄明白的问题（可不填）"
          className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm outline-none compact-input"
        />
        {titleError && (
          <p role="alert" className="mt-2 text-sm font-medium text-red-600">
            {titleError}
          </p>
        )}
        <button
          type="submit"
          disabled={create.isPending}
          className="mt-2 rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-bold compact-btn text-white disabled:opacity-60"
        >
          {create.isPending ? "创建中…" : "创建研究主题"}
        </button>
      </form>

      {data.topics.length === 0 ? (
        <div className="mt-2.5 rounded-2xl bg-[var(--surface)] p-4 text-center shadow-sm">
          <BookOpenText className="mx-auto h-8 w-8 text-[var(--dim)]" aria-hidden="true" />
          <p className="mt-2 font-bold">还没有研究主题</p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            建一个主题，把相关收藏挂进来，一键生成带出处的中文简报。
          </p>
          <button type="button" onClick={props.onGoSearch} className="mt-3 font-bold text-[var(--accent)]">
            先去搜索搜集 →
          </button>
        </div>
      ) : (
        <ul className="mt-2.5 space-y-2">
          {data.topics.map((topic) => (
            <TopicCard
              key={`${topic.id}-${topic.updatedAt}`}
              topic={topic}
              items={data.items}
              onNotice={props.onNotice}
              invalidate={props.invalidate}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function TopicCard(props: {
  topic: Topic;
  items: SavedItem[];
  onNotice: (s: string) => void;
  invalidate: () => void;
}) {
  const { topic } = props;
  const [open, setOpen] = useState(false);
  const [briefDraft, setBriefDraft] = useState(topic.brief);
  const [editingBrief, setEditingBrief] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pickId, setPickId] = useState("");

  const attached = topic.itemIds
    .map((id) => props.items.find((i) => i.id === id))
    .filter((i): i is SavedItem => Boolean(i));
  const unattached = props.items.filter((i) => !topic.itemIds.includes(i.id));

  const generate = useMutation({
    mutationFn: () => api.generateBrief({ topicId: topic.id }),
    onSuccess: (res) => {
      props.onNotice(res.message);
      if (res.ok) setOpen(true);
    },
    onError: () => props.onNotice("生成简报失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const saveBrief = useMutation({
    mutationFn: () => api.updateTopic({ id: topic.id, brief: briefDraft }),
    onSuccess: () => {
      props.onNotice("简报已保存。");
      setEditingBrief(false);
    },
    onError: () => props.onNotice("保存简报失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const removeTopic = useMutation({
    mutationFn: () => api.deleteTopic({ id: topic.id }),
    onSuccess: () => props.onNotice("研究主题已删除，收藏条目保留。"),
    onError: () => props.onNotice("删除失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const attach = useMutation({
    mutationFn: (itemId: number) => api.attachItem({ topicId: topic.id, itemId }),
    onSuccess: () => {
      props.onNotice("已挂进来。");
      setPickId("");
    },
    onError: () => props.onNotice("挂载失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const detach = useMutation({
    mutationFn: (itemId: number) => api.detachItem({ topicId: topic.id, itemId }),
    onSuccess: () => props.onNotice("已从这个主题移除（收藏保留）。"),
    onError: () => props.onNotice("移除失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  const copyBrief = async () => {
    try {
      await navigator.clipboard.writeText(topic.brief);
      props.onNotice("简报已复制。");
    } catch {
      props.onNotice("复制没成功，可以点「编辑简报」全选复制。");
    }
  };

  return (
    <li className="rounded-2xl bg-[var(--surface)] p-3 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-black leading-snug">{topic.title}</h3>
          {topic.question && <p className="mt-0.5 text-sm text-[var(--dim)]">想弄明白：{topic.question}</p>}
          <p className="mt-1 text-xs text-[var(--dim)]">
            已挂 {attached.length} 条收藏 · 更新于 {fmtDate(topic.updatedAt)}
            {topic.brief ? " · 已有简报" : " · 还没生成简报"}
          </p>
        </div>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="shrink-0 rounded-xl border border-[var(--border)] px-3.5 py-2 text-sm font-bold"
        >
          {open ? "收起" : "打开研究"}
        </button>
      </div>

      {open && (
        <div className="mt-4 space-y-4">
          <div>
            <h4 className="text-sm font-black">挂进来的收藏（{attached.length}）</h4>
            {attached.length === 0 ? (
              <p className="mt-1 text-sm text-[var(--dim)]">还没有。先在下面从「已存信息」里挑几条挂进来。</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {attached.map((item, idx) => (
                  <li key={item.id} className="flex items-start gap-2 rounded-xl bg-[var(--bg)] p-3">
                    <span className="mono shrink-0 text-sm font-bold text-[var(--accent)]">[{idx + 1}]</span>
                    <div className="min-w-0 flex-1">
                      <a href={item.url} target="_blank" rel="noreferrer" className="block text-sm font-bold leading-snug">
                        {item.title}
                      </a>
                      <p className="mt-0.5 text-xs text-[var(--dim)]">
                        {item.handle ? `@${item.handle} · ` : ""}
                        {KIND_LABEL[item.kind]} · {item.source}
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label={`把「${item.title}」从这个主题移除`}
                      disabled={detach.isPending}
                      onClick={() => detach.mutate(item.id)}
                      className="shrink-0 rounded-lg px-2 py-1 text-xs font-bold text-[var(--dim)]"
                    >
                      移除
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {unattached.length > 0 && (
              <div className="mt-2.5 flex gap-2">
                <select
                  aria-label="从已存信息里选择一条挂进来"
                  value={pickId}
                  onChange={(e) => setPickId(e.target.value)}
                  className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-sm compact-input"
                >
                  <option value="">从「已存信息」里挑一条挂进来…</option>
                  {unattached.map((i) => (
                    <option key={i.id} value={i.id}>
                      {i.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={!pickId || attach.isPending}
                  onClick={() => pickId && attach.mutate(Number(pickId))}
                  className="shrink-0 rounded-full bg-[var(--accent)] px-3 py-1.5 text-sm font-bold compact-btn text-white disabled:opacity-50"
                >
                  挂进来
                </button>
              </div>
            )}
            {props.items.length === 0 && (
              <p className="mt-1 text-sm text-[var(--dim)]">还没有已存信息，先去信息搜索里筛选勾选存几条。</p>
            )}
          </div>

          <div className="border-t border-[var(--border)] pt-4">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={generate.isPending || attached.length === 0}
                onClick={() => generate.mutate()}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-bold compact-btn text-white disabled:opacity-50"
              >
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                {generate.isPending ? "正在整理简报…" : topic.brief ? "重新生成简报" : "生成研究简报"}
              </button>
              {topic.brief && !editingBrief && (
                <>
                  <button
                    type="button"
                    onClick={copyBrief}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] px-3 py-1 text-[13px] font-bold compact-btn"
                  >
                    <Copy className="h-4 w-4" aria-hidden="true" /> 复制简报
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBriefDraft(topic.brief);
                      setEditingBrief(true);
                    }}
                    className="rounded-full border border-[var(--border)] px-3 py-1 text-[13px] font-bold compact-btn"
                  >
                    编辑简报
                  </button>
                </>
              )}
            </div>
            {attached.length === 0 && (
              <p className="mt-2 text-sm text-[var(--dim)]">挂进收藏后才能生成简报，简报只依据已存条目并标注出处。</p>
            )}
            {topic.brief && !editingBrief && (
              <div className="mt-2 rounded-xl bg-[var(--bg)] p-4">
                <Markdownish text={topic.brief} />
              </div>
            )}
            {editingBrief && (
              <div className="mt-3">
                <textarea
                  {...FIELDS.updateTopic.brief}
                  aria-label={`编辑「${topic.title}」的简报`}
                  value={briefDraft}
                  onChange={(e) => setBriefDraft(e.target.value)}
                  rows={12}
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3.5 text-sm leading-relaxed outline-none"
                />
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    disabled={saveBrief.isPending}
                    onClick={() => saveBrief.mutate()}
                    className="rounded-full bg-[var(--accent)] px-5 py-2 font-bold text-white disabled:opacity-60"
                  >
                    保存简报修改
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingBrief(false)}
                    className="rounded-full border border-[var(--border)] px-3 py-1 text-[13px] font-bold compact-btn"
                  >
                    不改了
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="border-t border-[var(--border)] pt-2">
            {confirmDelete ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold">确定删除这个研究主题？收藏条目会保留。</span>
                <button
                  type="button"
                  disabled={removeTopic.isPending}
                  onClick={() => removeTopic.mutate()}
                  className="rounded-full bg-red-600 px-3 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
                >
                  确定删除
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-full border border-[var(--border)] px-3 py-1 text-[13px] font-bold compact-btn"
                >
                  先不删
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1.5 rounded-full border border-red-300 px-3 py-1 text-[13px] font-bold compact-btn text-red-600"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" /> 删除这个研究主题
              </button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

/* ---------------- 添加关注（主界面不列已关注账号；点「关注这个账号」
   右边的「管理X账号」弹出已关注账号列表，在里面管理，参照兴趣点管理；
   话题就是兴趣点，不单独关注） ---------------- */

function WatchSection(props: {
  data: State;
  onNotice: (s: string) => void;
  invalidate: () => void;
  onSearch: (q: string, m: Mode, watchId?: number) => void;
}) {
  const { data } = props;
  const [value, setValue] = useState("");
  const [valueError, setValueError] = useState("");
  const [managerOpen, setManagerOpen] = useState(false);

  const add = useMutation({
    mutationFn: () => api.addWatch({ kind: "account", value: value.trim() }),
    onMutate: () => setValueError(""),
    onSuccess: (res) => {
      props.onNotice(
        res.alreadyExists
          ? `${res.value} 已经在关注列表里了（关注列表共 ${res.watchlistCount} 个），点「管理X账号」能看到。`
          : `已把 ${res.value} 加入关注账号（现在共 ${res.watchlistCount} 个），点「管理X账号」能看到；它后面的「新帖自动入库」开关默认打开，你离线时它发新帖会自动存进「已存信息」。`,
      );
      setValue("");
      setValueError("");
    },
    onError: (error) => {
      const detail = error instanceof Error && error.message ? `：${error.message}` : "";
      const text = `添加关注失败${detail}。没有加进去，请检查后重新点「关注这个账号」。`;
      setValueError(text);
      props.onNotice(text);
    },
    onSettled: props.invalidate,
  });

  return (
    <section className="mt-4">
      <form
        className="rounded-2xl bg-[var(--surface)] p-3 shadow-sm"
        onSubmit={(e) => {
          e.preventDefault();
          if (!value.trim()) {
            setValueError("先输入账号，如 @OpenAI。");
            return;
          }
          add.mutate();
        }}
      >
        <h3 className="flex items-center gap-2 font-black">
          <Eye className="h-4 w-4" aria-hidden="true" /> 添加关注
        </h3>
        <input
          {...FIELDS.addWatch.value}
          aria-label="要关注的 X 账号"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="如 @OpenAI"
          className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm outline-none compact-input"
        />
        {valueError && (
          <p role="alert" className="mt-2 text-sm font-medium text-red-600">
            {valueError}
          </p>
        )}
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="submit"
            disabled={add.isPending}
            className="rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-bold compact-btn text-white disabled:opacity-60"
          >
            {add.isPending ? "添加中…" : "关注这个账号"}
          </button>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={`管理X账号，已关注 ${data.watchlist.length} 个账号`}
            onClick={() => setManagerOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-bold compact-btn text-white"
          >
            管理X账号
            <span
              aria-hidden="true"
              className="mono inline-flex min-w-5 items-center justify-center rounded-full bg-white px-1 text-xs font-bold leading-5 text-[var(--accent)]"
            >
              {data.watchlist.length}
            </span>
          </button>
        </div>
      </form>

      {managerOpen && (
        <WatchManagerPanel
          watchlist={data.watchlist}
          onClose={() => setManagerOpen(false)}
          onNotice={props.onNotice}
          invalidate={props.invalidate}
          onSearch={(q, m, watchId) => {
            setManagerOpen(false);
            props.onSearch(q, m, watchId);
          }}
        />
      )}
    </section>
  );
}

/* 管理X账号弹窗：主界面不列已关注账号，点「关注这个账号」右边的
   「管理X账号」弹出这里。已关注账号一个一行，行尾垃圾桶图标点一下
   就删掉这个关注账号；每行也可搜最新动态、开关新帖自动入库；
   列表上方也可立即检查一轮关注账号新帖。 */
function WatchManagerPanel(props: {
  watchlist: State["watchlist"];
  onClose: () => void;
  onNotice: (s: string) => void;
  invalidate: () => void;
  onSearch: (q: string, m: Mode, watchId?: number) => void;
}) {
  const remove = useMutation({
    mutationFn: (id: number) => api.deleteWatch({ id }),
    onSuccess: () => props.onNotice("已删掉这个关注账号。"),
    onError: () => props.onNotice("删除关注账号失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const toggleAutoSave = useMutation({
    mutationFn: (args: { id: number; enabled: boolean }) => api.setWatchAutoSave(args),
    onSuccess: (res) => props.onNotice(res.message),
    onError: () => props.onNotice("开关没改成，请再点一次。"),
    onSettled: props.invalidate,
  });
  const checkNewPosts = useMutation({
    mutationFn: () => api.collectWatchAccounts({ limit: 5 }),
    onSuccess: (res) => props.onNotice(res.message),
    onError: () => props.onNotice("检查新帖没成功，稍等一下再点一次。"),
    onSettled: props.invalidate,
  });
  const autoSaveOnCount = props.watchlist.filter((w) => w.autoSaveNewPosts).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="管理X账号"
    >
      <div className="chat-panel max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-[var(--surface)] px-4 pb-safe pt-3 text-[var(--text)] shadow-2xl sm:rounded-2xl sm:pb-4">
        <div className="flex items-center gap-2">
          <h2 className="flex-1 text-base font-black">管理X账号 · {props.watchlist.length} 个</h2>
          <button
            type="button"
            aria-label="关闭管理X账号"
            onClick={props.onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--bg)] text-[var(--dim)]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        <p className="mt-1 text-[13px] leading-snug text-[var(--dim)]">
          已关注的账号一行一个：点行尾的垃圾桶图标就删掉这个关注账号；也可搜最新动态、开关新帖自动入库（默认开）。
        </p>
        {props.watchlist.length > 0 && (
          <button
            type="button"
            disabled={checkNewPosts.isPending || autoSaveOnCount === 0}
            onClick={() => checkNewPosts.mutate()}
            className="mt-2 rounded-full border border-[var(--accent)] px-3 py-1 text-[13px] font-bold compact-btn text-[var(--accent)] disabled:opacity-50"
          >
            {checkNewPosts.isPending
              ? "正在检查关注账号新帖…"
              : autoSaveOnCount === 0
                ? "立即检查关注账号新帖（开关都关着）"
                : `立即检查关注账号新帖（${autoSaveOnCount} 个账号开着自动入库）`}
          </button>
        )}
        {props.watchlist.length === 0 ? (
          <p className="mt-3 rounded-2xl bg-[var(--bg)] p-4 text-center text-sm text-[var(--dim)]">
            还没有关注账号。先关掉这里，在添加关注模块把常看的账号加进来，以后一键搜最新动态；话题请录为上面的兴趣点。
          </p>
        ) : (
          <ul className="mt-3 space-y-1.5">
            {props.watchlist.map((w) => (
              <li
                key={w.id}
                className="flex items-center gap-2 rounded-xl bg-[var(--bg)] px-2.5 py-1.5"
              >
                <AvatarBlock handle={w.value.replace(/^@/, "")} source={w.value} small />
                <div className="min-w-0 flex-1">
                  <p className="mono truncate text-sm font-black leading-tight">{w.value}</p>
                  <p className="truncate text-[11px] leading-tight text-[var(--dim)]">
                    {w.autoSaveNewPosts ? "新帖自动入库开着" : "新帖自动入库关着"}
                    {w.lastSearchedAt ? ` · 上次搜于 ${fmtDate(w.lastSearchedAt)}` : " · 还没搜过"}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={`搜 ${w.value} 的最新动态`}
                  title="搜最新动态"
                  onClick={() => props.onSearch(w.value, "account", w.id)}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--accent)]"
                >
                  <Search className="h-4.5 w-4.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  role="switch"
                  aria-checked={w.autoSaveNewPosts}
                  aria-label={`${w.value} 新帖自动加入数据库`}
                  title="新帖自动入库"
                  disabled={toggleAutoSave.isPending}
                  onClick={() => toggleAutoSave.mutate({ id: w.id, enabled: !w.autoSaveNewPosts })}
                  className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-60 ${
                    w.autoSaveNewPosts ? "bg-[var(--accent)]" : "bg-[var(--border)]"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${
                      w.autoSaveNewPosts ? "left-[22px]" : "left-0.5"
                    }`}
                  />
                </button>
                <button
                  type="button"
                  aria-label={`删除关注账号 ${w.value}`}
                  title="删除这个关注账号"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(w.id)}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-red-600 disabled:opacity-60"
                >
                  <Trash2 className="h-4.5 w-4.5" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/* ---------------- 搜索历史（放在兴趣点页最后） ---------------- */

function HistorySection(props: {
  data: State;
  onNotice: (s: string) => void;
  invalidate: () => void;
  onSearch: (q: string, m: Mode, watchId?: number) => void;
}) {
  const { data } = props;
  const [confirmClear, setConfirmClear] = useState(false);

  const deleteHistory = useMutation({
    mutationFn: (id: number) => api.deleteHistory({ id }),
    onError: () => props.onNotice("删除历史失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const clearHistory = useMutation({
    mutationFn: () => api.clearHistory({}),
    onSuccess: () => {
      props.onNotice("搜索历史已清空。");
      setConfirmClear(false);
    },
    onError: () => props.onNotice("清空历史失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  return (
    <section className="mt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-black">
          <History className="h-4 w-4" aria-hidden="true" /> 搜索历史
        </h2>
        {data.history.length > 0 &&
          (confirmClear ? (
            <span className="flex items-center gap-2">
              <span className="text-sm font-bold">确定清空？</span>
              <button
                type="button"
                disabled={clearHistory.isPending}
                onClick={() => clearHistory.mutate()}
                className="rounded-full bg-red-600 px-2.5 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
              >
                确定清空
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[13px] font-bold compact-btn"
              >
                先不清
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[13px] font-bold compact-btn text-[var(--dim)]"
            >
              清空全部历史
            </button>
          ))}
      </div>
      {data.history.length === 0 ? (
        <p className="mt-3 text-sm text-[var(--dim)]">还没有搜索历史。搜过的内容会出现在这里，可一键重搜。</p>
      ) : (
        <ul className="mt-3 divide-y divide-[var(--border)] rounded-2xl bg-[var(--surface)] px-4 shadow-sm">
          {data.history.map((h) => (
            <li key={h.id} className="flex items-center gap-2 py-2">
              <button
                type="button"
                onClick={() => props.onSearch(h.query, (h.mode as Mode) || "all")}
                aria-label={`重新搜索「${h.query}」`}
                className="min-w-0 flex-1 text-left"
              >
                <span className="block truncate font-semibold">{h.query}</span>
                <span className="text-xs text-[var(--dim)]">
                  {MODES.find((m) => m.id === h.mode)?.label ?? h.mode} · {h.resultCount} 条 · {fmtDate(h.createdAt)}
                </span>
              </button>
              <button
                type="button"
                aria-label={`删除历史「${h.query}」`}
                disabled={deleteHistory.isPending}
                onClick={() => deleteHistory.mutate(h.id)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[var(--dim)]"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ---------------- 兴趣点与离线搜集 ---------------- */

/* 兴趣点 + 关注的账号放在一起，就是对现在研究的信息范围方向的描述 */
function ResearchScopeSummary({ data }: { data: State }) {
  const isEmpty = data.interests.length === 0 && data.watchlist.length === 0;

  const group = (label: string, values: string[]) =>
    values.length > 0 ? (
      <div className="mt-2">
        <p className="text-xs font-bold text-[var(--dim)]">
          {label} · {values.length} 个
        </p>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {values.map((v) => (
            <span
              key={`${label}-${v}`}
              className="mono max-w-full break-words rounded-lg bg-[var(--bg)] px-2 py-0.5 text-xs font-semibold"
            >
              {v}
            </span>
          ))}
        </div>
      </div>
    ) : null;

  return (
    <div className="rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-3 shadow-sm">
      <h2 className="text-base font-black">我现在研究的信息范围和方向</h2>
      <p className="mt-1 text-[13px] leading-snug text-[var(--dim)]">
        兴趣点和关注的账号合起来就是你的研究方向。
      </p>
      {isEmpty ? (
        <p className="mt-3 text-sm font-medium">
          还没有定下研究范围，先在下面录入兴趣点或添加关注。
        </p>
      ) : (
        <>
          {group(
            "兴趣点（Muse 离线慢慢搜）",
            data.interests.map((i) => (i.enabled ? i.title : `${i.title}（已暂停）`)),
          )}
          {group("关注的账号", data.watchlist.map((w) => w.value))}
        </>
      )}
    </div>
  );
}

/* ---------- 兴趣点离线提炼搜集参数（录入和编辑共用） ----------
   搜集周期（默认每 4 小时一次，可设 1–72 小时）+ 提炼条数上限（默认 50）+ 发帖时间范围（默认最近一天）+ 账号范围
   （「只从已关注账号获取」那一行最右边是开关 + 「选择账号」按钮：
   关=全部信息且按钮置灰不可用；开时点按钮进去选账号，默认全部选中，
   可一键全选，也可只勾选部分）
   + 再按兴趣点限定（这一行最右边是「选择兴趣点」按钮，点开在下方
   弹出兴趣点列表：默认把当前兴趣点列表全部选上，可只选一部分，
   「一键全选」一下全选，选完点「确定」列表收起来；选中的就是用来
   搜集信息的兴趣点，没选中的手动和后台都不搜。不再另加一行
   「兴趣点范围」，避免重复；这一行下面的说明字移到小问号里）。 */
type InterestParamsForm = {
  collectIntervalHours: string;
  refineLimit: string;
  timeRange: Interest["timeRange"];
  timeStart: string;
  accountScope: Interest["accountScope"];
  accountHandles: string[];
};

const DEFAULT_INTEREST_PARAMS: InterestParamsForm = {
  collectIntervalHours: "4",
  refineLimit: "50",
  timeRange: "last_1d",
  timeStart: "",
  accountScope: "all",
  accountHandles: [],
};

const TIME_RANGE_OPTIONS: { id: Interest["timeRange"]; label: string; short: string }[] = [
  { id: "last_1h", label: "最近一小时", short: "1小时" },
  { id: "last_6h", label: "最近六小时", short: "6小时" },
  { id: "last_1d", label: "最近一天", short: "1天" },
  { id: "last_3d", label: "最近三天", short: "3天" },
  { id: "last_7d", label: "最近一周", short: "1周" },
  { id: "last_30d", label: "最近一个月", short: "1月" },
  { id: "since", label: "从起始时间到现在", short: "起始" },
  { id: "all", label: "不限时间", short: "不限" },
];

/* 账号范围：「只从已关注账号获取」那一行最右边放开关和进入
   账号选择界面的按钮（顺序：开关、「选择账号」）。
   关着（accountScope=all）从全部信息里搜，「选择账号」按钮置灰不可用；
   开关打开按钮才可用，点进去多选要提取内容的已关注账号，默认全部
   选中，界面里还有「一键全选」点一下就全选——全部勾选存 followed_all
   （以后新加的已关注账号也算进来），只勾选部分存 followed_some +
   勾选的账号。 */

function validateParamsForm(form: InterestParamsForm): string {
  const interval = Number(form.collectIntervalHours);
  if (!Number.isInteger(interval) || interval < 1 || interval > 72) {
    return "搜集周期填 1 到 72 之间的整数小时，如默认的 4（每 4 小时搜一轮）。";
  }
  const limit = Number(form.refineLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    return "提炼条数上限填 1 到 200 之间的整数，如 50。";
  }
  if (form.timeRange === "since") {
    if (!form.timeStart) return "发帖时间选了「从起始时间到现在」，请先设定起始时间。";
    if (new Date(form.timeStart).getTime() > Date.now()) return "起始时间不能设在将来。";
  }
  if (form.accountScope === "followed_some" && form.accountHandles.length === 0) {
    return "「只从已关注账号获取」开关已打开，请点同一行最右边的「选择账号」按钮，进去至少勾选一个已关注账号，或点「一键全选」。";
  }
  return "";
}

function paramsPayload(form: InterestParamsForm) {
  return {
    collectIntervalHours: Number(form.collectIntervalHours),
    refineLimit: Number(form.refineLimit),
    timeRange: form.timeRange,
    timeStart:
      form.timeRange === "since" && form.timeStart ? new Date(form.timeStart).toISOString() : null,
    accountScope: form.accountScope,
    accountHandles: form.accountHandles,
  };
}

function InterestParamsFields(props: {
  value: InterestParamsForm;
  onChange: (next: InterestParamsForm) => void;
  watchAccounts: string[];
  // 「再按兴趣点限定」行最右边「选择兴趣点」选的就是用来搜集信息的
  // 兴趣点（collectSelected，默认全部选上）；不再另有一行「兴趣点范围」。
  collectInterests: Interest[];
  onCollectToggle: (id: number, collectSelected: boolean) => void;
  onCollectSelectAll: () => void;
  collectSelectionPending: boolean;
  interestPickerOpen: boolean;
  onInterestPickerOpenChange: (open: boolean) => void;
  limitInputProps: Record<string, unknown>;
  intervalInputProps: Record<string, unknown>;
  labelPrefix: string;
}) {
  const { value, onChange } = props;
  const [accountPickerOpen, setAccountPickerOpen] = useState(false);
  const set = (patch: Partial<InterestParamsForm>) => onChange({ ...value, ...patch });
  const toggleIn = (list: string[], item: string) =>
    list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
  const pill = (active: boolean, compact = false) =>
    `rounded-full py-0.5 font-semibold leading-tight whitespace-nowrap compact-btn-sm ${
      compact ? "px-[3px] text-[11px]" : "px-1.5 text-xs"
    } ${
      active ? "bg-[var(--accent-soft)] text-[var(--accent)]" : "bg-[var(--bg)] text-[var(--dim)]"
    }`;
  const checkList = (
    options: string[],
    selected: string[],
    onToggle: (item: string) => void,
    ariaLabel: string,
    emptyText: string,
  ) => {
    const extra = selected.filter((x) => !options.includes(x));
    const all = [...options, ...extra];
    if (all.length === 0) return <p className="mt-0.5 text-xs leading-tight text-[var(--dim)]">{emptyText}</p>;
    return (
      <div className="mt-0.5 flex max-h-36 flex-wrap gap-1 overflow-y-auto" role="group" aria-label={ariaLabel}>
        {all.map((option) => (
          <label
            key={option}
            className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold leading-tight ${
              selected.includes(option)
                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                : "bg-[var(--bg)] text-[var(--dim)]"
            }`}
          >
            <input
              type="checkbox"
              className="compact-checkbox"
              aria-label={`${ariaLabel} ${option}`}
              checked={selected.includes(option)}
              onChange={() => onToggle(option)}
            />
            <span className="mono break-words">{option}</span>
            {extra.includes(option) && <span>（已不在列表里）</span>}
          </label>
        ))}
      </div>
    );
  };

  /* 「只从已关注账号获取」同一行最右边的开关 + 「选择账号」按钮：
     关=all（全部信息）且按钮置灰不可用；开时点按钮进去多选，
     默认全部选中；全部勾选=followed_all，只勾选部分=followed_some。 */
  const onlyFollowed = value.accountScope !== "all";
  const watchHandles = props.watchAccounts.map((a) => a.replace(/^@/, ""));
  const selectedHandles =
    value.accountScope === "followed_all" ? watchHandles : value.accountHandles;
  const selectedInWatchCount = watchHandles.filter((h) => selectedHandles.includes(h)).length;
  const allAccountsSelected =
    watchHandles.length > 0 &&
    selectedInWatchCount === watchHandles.length &&
    selectedHandles.every((h) => watchHandles.includes(h));
  const applyAccountSelection = (handles: string[]) => {
    const clean = [...new Set(handles)];
    const isAll =
      watchHandles.length > 0 &&
      clean.length === watchHandles.length &&
      watchHandles.every((h) => clean.includes(h));
    set(
      isAll
        ? { accountScope: "followed_all", accountHandles: clean }
        : { accountScope: "followed_some", accountHandles: clean },
    );
  };
  const toggleOnlyFollowed = (on: boolean) => {
    if (!on) {
      // 关掉开关回到全部信息，「选择账号」按钮置灰不可用，选择界面收起
      setAccountPickerOpen(false);
      set({ accountScope: "all", accountHandles: selectedHandles });
    } else {
      // 开关一打开默认全部选中已关注账号；要只提取其中几个，
      // 点同一行最右边的「选择账号」按钮进去取消勾选不要的
      set({ accountScope: "followed_all", accountHandles: watchHandles });
    }
  };

  // 默认全部选上：新录入的兴趣点 collectSelected 默认为 true；
  // 这里数的是当前列表里选中的个数（可只选一部分）。
  const collectSelectedCount = props.collectInterests.filter((i) => i.collectSelected).length;

  return (
    <div className="mt-1.5 space-y-1.5 rounded-xl bg-[var(--bg)] p-2">
      <div>
        <label className="flex flex-wrap items-center gap-1.5 text-[13px] font-bold leading-tight">
          搜集周期：每
          <input
            {...props.intervalInputProps}
            aria-label={`${props.labelPrefix}搜集周期（小时）`}
            value={value.collectIntervalHours}
            onChange={(e) => set({ collectIntervalHours: e.target.value })}
            className="w-10 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-1 py-0.5 text-center text-sm leading-tight outline-none compact-input-sm"
          />
          小时搜集一次
        </label>
        <div className="mt-1 flex flex-nowrap gap-0.5" role="group" aria-label={`${props.labelPrefix}搜集周期快捷选择`}>
          {[2, 4, 8, 12, 24, 72].map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={value.collectIntervalHours === String(n)}
              aria-label={`每 ${n} 小时${n === 4 ? "（默认）" : ""}`}
              onClick={() => set({ collectIntervalHours: String(n) })}
              className={pill(value.collectIntervalHours === String(n), true)}
            >
              {n}小时
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="flex flex-nowrap items-center gap-1.5">
          <label className="flex flex-nowrap items-center gap-1 text-[13px] font-bold leading-tight whitespace-nowrap">
            提炼条数上限
            <input
              {...props.limitInputProps}
              aria-label={`${props.labelPrefix}提炼条数上限`}
              value={value.refineLimit}
              onChange={(e) => set({ refineLimit: e.target.value })}
              className="w-12 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-1 py-0.5 text-center text-sm leading-tight outline-none compact-input-sm"
            />
            条
          </label>
          <div className="flex flex-nowrap gap-0.5" role="group" aria-label={`${props.labelPrefix}提炼条数上限快捷选择`}>
            {[5, 10, 20, 50, 100].map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={value.refineLimit === String(n)}
                aria-label={`${n} 条`}
                onClick={() => set({ refineLimit: String(n) })}
                className={pill(value.refineLimit === String(n), true)}
              >
                {n}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div>
        <div className="flex flex-nowrap items-center gap-[2px]" role="group" aria-label={`${props.labelPrefix}发帖时间范围`}>
          <span className="text-xs font-bold leading-tight whitespace-nowrap">发帖</span>
          {TIME_RANGE_OPTIONS.filter(
            (option) => option.id !== "last_3d" && option.id !== "all",
          ).map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={value.timeRange === option.id}
              aria-label={option.id === "since" ? "从起始时间到现在" : undefined}
              onClick={() => set({ timeRange: option.id })}
              className={`rounded-full px-[2px] py-0.5 text-[10px] font-semibold leading-tight tracking-[-0.5px] whitespace-nowrap compact-btn-sm ${
                value.timeRange === option.id
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "bg-[var(--bg)] text-[var(--dim)]"
              }`}
            >
              {option.id === "since" ? "起始时间" : option.label}
            </button>
          ))}
        </div>
        {value.timeRange === "since" && (
          <label className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[13px] font-bold leading-tight">
            起始时间
            <input
              type="datetime-local"
              aria-label={`${props.labelPrefix}发帖起始时间`}
              value={value.timeStart}
              onChange={(e) => set({ timeStart: e.target.value })}
              className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-sm leading-tight outline-none compact-input-sm"
            />
            到现在
          </label>
        )}
      </div>

      <div>
        <p className="text-[13px] font-bold leading-tight">账号范围</p>
        <div className="mt-1 flex items-center gap-1.5">
          <p className="min-w-0 flex-1 truncate text-[13px] font-bold leading-tight">只从已关注账号获取</p>
          <button
            type="button"
            role="switch"
            aria-checked={onlyFollowed}
            aria-label={`${props.labelPrefix}只从已关注账号获取`}
            onClick={() => toggleOnlyFollowed(!onlyFollowed)}
            className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
              onlyFollowed ? "bg-[var(--accent)]" : "bg-[var(--border)]"
            }`}
          >
            <span
              aria-hidden="true"
              className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all ${
                onlyFollowed ? "left-[22px]" : "left-0.5"
              }`}
            />
          </button>
          <span className="shrink-0 text-xs font-bold text-[var(--dim)]">
            {onlyFollowed ? "开" : "关"}
          </span>
          <button
            type="button"
            aria-expanded={onlyFollowed && accountPickerOpen}
            aria-label={`${props.labelPrefix}选择账号`}
            disabled={!onlyFollowed}
            onClick={() => setAccountPickerOpen((open) => !open)}
            className={`shrink-0 rounded-full px-2 py-0.5 text-[13px] font-bold leading-tight compact-btn-sm ${
              onlyFollowed
                ? "border border-[var(--accent)] text-[var(--accent)]"
                : "cursor-not-allowed border border-[var(--border)] text-[var(--dim)] opacity-50"
            }`}
          >
            选择账号
            {onlyFollowed &&
              props.watchAccounts.length > 0 &&
              `（${selectedInWatchCount}/${props.watchAccounts.length}）`}
          </button>
        </div>
        <p className="mt-0.5 text-xs leading-tight text-[var(--dim)]">
          {onlyFollowed
            ? props.watchAccounts.length === 0
              ? "开关开着：先在下面添加关注账号，添加后默认全部选中。"
              : allAccountsSelected
                ? `开关开着：只收全部 ${props.watchAccounts.length} 个已关注账号自己发布的内容。`
                : `开关开着：只收已选的 ${selectedInWatchCount} 个已关注账号自己发布的内容。`
            : "开关关着：从全部信息里搜，不限账号。"}
        </p>
        {onlyFollowed && accountPickerOpen && (
          <div className="mt-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2">
            <div className="flex flex-wrap items-center gap-1">
              <p className="min-w-0 flex-1 text-[13px] font-bold leading-tight">
                选择要提取内容的已关注账号
                {props.watchAccounts.length > 0 &&
                  (allAccountsSelected
                    ? ` · 已全部选中（${props.watchAccounts.length} 个）`
                    : ` · 已选 ${selectedInWatchCount}/${props.watchAccounts.length} 个`)}
              </p>
              <button
                type="button"
                aria-label={`${props.labelPrefix}一键全选已关注账号`}
                disabled={allAccountsSelected || props.watchAccounts.length === 0}
                onClick={() => applyAccountSelection(watchHandles)}
                className="shrink-0 rounded-full border border-[var(--accent)] px-2 py-0.5 text-xs font-bold leading-tight compact-btn-sm text-[var(--accent)] disabled:opacity-50"
              >
                一键全选
              </button>
              <button
                type="button"
                aria-label={`${props.labelPrefix}选好账号，收起选择界面`}
                onClick={() => setAccountPickerOpen(false)}
                className="shrink-0 rounded-full bg-[var(--accent)] px-2 py-0.5 text-xs font-bold leading-tight compact-btn-sm text-white"
              >
                选好了
              </button>
            </div>
            <p className="mt-0.5 text-xs leading-tight text-[var(--dim)]">
              默认全部选中，取消勾选不要的账号即可。
            </p>
            {checkList(
              props.watchAccounts,
              selectedHandles.map((h) => `@${h}`),
              (option) =>
                applyAccountSelection(toggleIn(selectedHandles, option.replace(/^@/, ""))),
              `${props.labelPrefix}选择已关注账号`,
              "关注列表里还没有账号，先在下面添加关注账号。",
            )}
            {props.watchAccounts.length > 0 && allAccountsSelected && (
              <p className="mt-0.5 text-xs leading-tight text-[var(--dim)]">
                全部选中时，以后新加的已关注账号也会算进来。
              </p>
            )}
          </div>
        )}
      </div>

      <div>
        <div className="flex items-center gap-1.5">
          <p className="min-w-0 flex-1 truncate text-[13px] font-bold leading-tight">再按兴趣点限定</p>
          <button
            type="button"
            aria-expanded={props.interestPickerOpen}
            onClick={() => props.onInterestPickerOpenChange(!props.interestPickerOpen)}
            className="shrink-0 rounded-full border border-[var(--accent)] px-2 py-0.5 text-[13px] font-bold leading-tight compact-btn-sm text-[var(--accent)]"
          >
            选择兴趣点
          </button>
        </div>
        {props.interestPickerOpen && (
          <div className="mt-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2">
            <div className="flex flex-wrap items-center gap-1">
              <p className="min-w-0 flex-1 text-[13px] font-bold leading-tight">
                兴趣点列表
                {props.collectInterests.length > 0 &&
                  (collectSelectedCount === props.collectInterests.length
                    ? ` · 已全部选中（${props.collectInterests.length} 个）`
                    : ` · 已选 ${collectSelectedCount}/${props.collectInterests.length} 个`)}
              </p>
              <button
                type="button"
                disabled={
                  props.collectSelectionPending ||
                  props.collectInterests.length === 0 ||
                  collectSelectedCount === props.collectInterests.length
                }
                onClick={props.onCollectSelectAll}
                className="shrink-0 rounded-full border border-[var(--accent)] px-2 py-0.5 text-xs font-bold leading-tight compact-btn-sm text-[var(--accent)] disabled:opacity-50"
              >
                一键全选
              </button>
            </div>
            {props.collectInterests.length === 0 ? (
              <p className="mt-1 text-xs leading-tight text-[var(--dim)]">
                还没有兴趣点，先在上面录入一个，录入后默认全部选上。
              </p>
            ) : (
              <div
                className="mt-1 flex max-h-32 flex-wrap gap-1 overflow-y-auto"
                role="group"
                aria-label="选择用来搜集信息的兴趣点，可多选"
              >
                {props.collectInterests.map((interest) => (
                  <label
                    key={interest.id}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold leading-tight ${
                      interest.collectSelected
                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "bg-[var(--bg)] text-[var(--dim)]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="compact-checkbox"
                      aria-label={`选择兴趣点 ${interest.title}`}
                      checked={interest.collectSelected}
                      disabled={props.collectSelectionPending}
                      onChange={(e) => props.onCollectToggle(interest.id, e.target.checked)}
                    />
                    <span className="break-words">
                      {interest.title}
                      {!interest.enabled && "（已暂停）"}
                    </span>
                  </label>
                ))}
              </div>
            )}
            <div className="mt-1.5 flex justify-end">
              <button
                type="button"
                onClick={() => props.onInterestPickerOpenChange(false)}
                className="rounded-full bg-[var(--accent)] px-3 py-0.5 text-[13px] font-bold leading-tight compact-btn-sm text-white"
              >
                确定
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function InterestsTab(props: {
  data: State;
  onNotice: (s: string) => void;
  invalidate: () => void;
  onSearch: (q: string, m: Mode, watchId?: number) => void;
}) {
  const { data } = props;
  const [title, setTitle] = useState("");
  const [keywords, setKeywords] = useState("");
  const [note, setNote] = useState("");
  const [mode, setMode] = useState<Exclude<Mode, "accounts">>("all");
  const [params, setParams] = useState<InterestParamsForm>(DEFAULT_INTEREST_PARAMS);
  const [titleError, setTitleError] = useState("");
  const [analysis, setAnalysis] = useState("");
  const [interestManagerOpen, setInterestManagerOpen] = useState(false);
  const [interestPickerOpen, setInterestPickerOpen] = useState(false);

  // 录入兴趣点模块一次只录一个：点「录入兴趣点」录入这一个，
  // 表单清空，可以接着再录下一个；已录入的在「兴趣点管理」弹窗里
  // 查看/编辑/删除，主界面不列列表；搜集在下面离线提炼搜集模块开始，
  // 录入本身不开始搜集。
  const add = useMutation({
    mutationFn: (oneTitle: string) =>
      api.addInterest({
        title: oneTitle,
        keywords: keywords.trim(),
        note: note.trim(),
        mode,
      }),
    onSuccess: (res, oneTitle) => {
      if (res.alreadyExists) {
        props.onNotice(
          `「${oneTitle}」已经录过了；要改它，点「录入兴趣点」右边的「兴趣点管理」，在弹窗里点它的名字、搜索词或想了解什么就能编辑。`,
        );
        return;
      }
      setTitle("");
      setKeywords("");
      setNote("");
      setTitleError("");
      props.onNotice(
        `已录入兴趣点「${oneTitle}」。可以接着再录下一个；要查看或修改已录入的，点「兴趣点管理」；录好后到下面的「离线提炼搜集」模块设定参数，点「开始离线搜集」。`,
      );
    },
    onError: (error) =>
      props.onNotice(
        `录入兴趣点失败${error instanceof Error && error.message ? `：${error.message}` : "，请再试一次。"}`,
      ),
    onSettled: props.invalidate,
  });

  // 「再按兴趣点限定」行「选择兴趣点」选的就是用来搜集信息的兴趣点：
  // 默认把当前兴趣点列表全部选上，可只选一部分；选择存进每个兴趣点
  // 的 collectSelected，没选中的手动开始和后台都不搜。不再另加一行
  // 「兴趣点范围」，避免重复。
  const setCollectScope = useMutation({
    mutationFn: async (changes: { id: number; collectSelected: boolean }[]) => {
      for (const change of changes) {
        await api.updateInterest(change);
      }
    },
    onError: () => props.onNotice("选择的兴趣点没存上，请再试一次。"),
    onSettled: props.invalidate,
  });

  // 离线提炼搜集模块的「开始离线搜集」：把这里设定的参数用到
  // 「选择兴趣点」选中的兴趣点上，再马上搜一轮提炼（选中的每轮最多先搜 5 个），
  // 之后后台按每个选中兴趣点自己的搜集周期继续搜。
  const [paramsError, setParamsError] = useState("");
  const startCollect = useMutation({
    mutationFn: async () => {
      const payload = paramsPayload(params);
      const selected = data.interests.filter((item) => item.enabled && item.collectSelected);
      for (const interest of selected) {
        await api.updateInterest({ id: interest.id, ...payload });
      }
      return api.collectInterests({ limit: Math.min(5, Math.max(1, selected.length)) });
    },
    onSuccess: (res) => props.onNotice(res.message),
    onError: () => props.onNotice("开始离线搜集没成功，请稍后再试。"),
    onSettled: props.invalidate,
  });

  const analyzeHits = useMutation({
    mutationFn: () =>
      api.analyzeResults({
        query: "离线搜集箱新结果",
        results: data.hits.slice(0, 15).map((h) => ({
          title: h.title,
          url: h.url,
          source: h.source,
          snippet: h.snippet,
          kind: h.kind,
          handle: h.handle,
        })),
      }),
    onSuccess: (res) => {
      setAnalysis(res.analysis);
      props.onNotice(res.message);
    },
    onError: () => props.onNotice("分析失败，请再试一次。"),
  });

  const saveHitsAsTopic = useMutation({
    mutationFn: () =>
      api.saveAnalysisAsTopic({
        title: "离线搜集研究",
        brief: analysis,
        originQuery: "兴趣点离线搜集",
        insertSource: "muse_offline" as const,
        items: data.hits.slice(0, 15).map((h) => ({
          title: h.title,
          url: h.url,
          source: h.source,
          snippet: h.snippet,
          kind: h.kind,
          handle: h.handle,
          publishedLabel: h.publishedLabel,
        })),
      }),
    onSuccess: (res) => props.onNotice(`已存为研究主题，新存入 ${res.savedCount} 条到「已存信息」，去「信息发掘」里继续。`),
    onError: () => props.onNotice("存为研究主题失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  const activeCount = data.interests.filter((i) => i.enabled).length;
  const collectSelectedCount = data.interests.filter((i) => i.enabled && i.collectSelected).length;

  return (
    <section className="pt-3">
      <ResearchScopeSummary data={data} />

      <form
        className="mt-3 rounded-2xl bg-[var(--surface)] p-3 shadow-sm"
        onSubmit={(e) => {
          e.preventDefault();
          const oneTitle = title.trim();
          if (!oneTitle) {
            setTitleError("给兴趣点起个名字，如「AI 机器人进展」。");
            return;
          }
          if (oneTitle.length > 200) {
            setTitleError("兴趣点名字太长（最多 200 字），请缩短后再录。");
            return;
          }
          setTitleError("");
          add.mutate(oneTitle);
        }}
      >
        <h3 className="flex items-center gap-2 font-black">
          <Plus className="h-4 w-4" aria-hidden="true" /> 录入兴趣点
        </h3>
        <input
          {...FIELDS.addInterest.title}
          aria-label="兴趣点名字"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="兴趣点名字，如：AI 机器人进展"
          className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm outline-none compact-input"
        />
        <p className="mt-1 text-xs leading-snug text-[var(--dim)]">
          一次录一个，点「录入兴趣点」录入，可接着再录；已录入的点右边「兴趣点管理」查看。
        </p>
        <input
          {...FIELDS.addInterest.keywords}
          aria-label="搜索词（可不填，默认用名字搜）"
          value={keywords}
          onChange={(e) => setKeywords(e.target.value)}
          placeholder="搜索词（可不填，默认用上面的名字搜）"
          className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm outline-none compact-input"
        />
        <input
          {...FIELDS.addInterest.note}
          aria-label="想了解什么（可不填）"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="想了解什么（可不填，如：新产品发布和大佬观点）"
          className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm outline-none compact-input"
        />
        <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="这个兴趣点的搜索方式">
          {MODES.filter(
            (m): m is (typeof MODES)[number] & { id: Exclude<Mode, "accounts"> } =>
              m.id !== "accounts",
          ).map((m) => (
            <button
              key={m.id}
              type="button"
              aria-pressed={mode === m.id}
              onClick={() => setMode(m.id)}
              className={`rounded-full px-2.5 py-1 text-xs font-semibold compact-btn ${
                mode === m.id ? "bg-[var(--accent-soft)] text-[var(--accent)]" : "bg-[var(--bg)] text-[var(--dim)]"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
        {titleError && (
          <p role="alert" className="mt-2 text-sm font-medium text-red-600">
            {titleError}
          </p>
        )}
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="submit"
            disabled={add.isPending}
            className="rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-bold compact-btn text-white disabled:opacity-60"
          >
            {add.isPending ? "录入中…" : "录入兴趣点"}
          </button>
          <button
            type="button"
            aria-haspopup="dialog"
            aria-label={`兴趣点管理，已录入 ${data.interests.length} 个兴趣点`}
            onClick={() => setInterestManagerOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-bold compact-btn text-white"
          >
            兴趣点管理
            <span
              aria-hidden="true"
              className="mono inline-flex min-w-5 items-center justify-center rounded-full bg-white px-1 text-xs font-bold leading-5 text-[var(--accent)]"
            >
              {data.interests.length}
            </span>
          </button>
        </div>
      </form>

      {interestManagerOpen && (
        <InterestManagerPanel
          interests={data.interests}
          onClose={() => setInterestManagerOpen(false)}
          onNotice={props.onNotice}
          invalidate={props.invalidate}
        />
      )}

      <div className="mt-4 rounded-2xl bg-[var(--surface)] p-2.5 shadow-sm">
        <h3 className="flex items-center gap-1.5 font-black leading-tight">
          <Moon className="h-4 w-4" aria-hidden="true" /> 离线提炼搜集
        </h3>
        <p className="mt-0.5 text-[13px] leading-tight text-[var(--dim)]">
          默认搜全部兴趣点；设定参数后点「开始离线搜集」。
        </p>
        <InterestParamsFields
          value={params}
          onChange={setParams}
          watchAccounts={data.watchlist.filter((w) => w.kind === "account").map((w) => w.value)}
          collectInterests={data.interests}
          onCollectToggle={(id, collectSelected) =>
            setCollectScope.mutate([{ id, collectSelected }])
          }
          onCollectSelectAll={() =>
            setCollectScope.mutate(
              data.interests
                .filter((i) => !i.collectSelected)
                .map((i) => ({ id: i.id, collectSelected: true })),
            )
          }
          collectSelectionPending={setCollectScope.isPending}
          interestPickerOpen={interestPickerOpen}
          onInterestPickerOpenChange={setInterestPickerOpen}
          limitInputProps={FIELDS.addInterest.refineLimit}
          intervalInputProps={FIELDS.addInterest.collectIntervalHours}
          labelPrefix="离线提炼搜集"
        />
        {paramsError && (
          <p role="alert" className="mt-1.5 text-sm font-medium leading-tight text-red-600">
            {paramsError}
          </p>
        )}
        <button
          type="button"
          disabled={startCollect.isPending}
          onClick={() => {
            if (activeCount === 0) {
              setParamsError("还没有启用中的兴趣点，先在上面「录入兴趣点」模块录入一个，再开始离线搜集。");
              return;
            }
            if (collectSelectedCount === 0) {
              setParamsError("一个兴趣点都没选，先点「再按兴趣点限定」那一行最右边的「选择兴趣点」至少选一个（或一键全选），再开始离线搜集。");
              setInterestPickerOpen(true);
              return;
            }
            const error = validateParamsForm(params);
            if (error) {
              setParamsError(error);
              return;
            }
            setParamsError("");
            startCollect.mutate();
          }}
          className="mt-1.5 rounded-full bg-[var(--accent)] px-4 py-1 text-sm font-bold leading-tight compact-btn-sm text-white disabled:opacity-60"
        >
          {startCollect.isPending ? "正在开始离线搜集…" : "开始离线搜集"}
        </button>
        <p className="mt-0.5 text-xs leading-tight text-[var(--dim)]">
          不用等周期，点「开始离线搜集」马上搜一轮。
          {activeCount === 0
            ? "现在还没有启用中的兴趣点，先在上面录入一个。"
            : collectSelectedCount === 0 && "一个兴趣点都没选，选了才能开始搜集。"}
        </p>
      </div>

      <WatchSection data={data} onNotice={props.onNotice} invalidate={props.invalidate} onSearch={props.onSearch} />

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-black">
          <Inbox className="h-4 w-4" aria-hidden="true" /> 离线搜集箱 · 提炼后留下的新结果 {data.hits.length} 条
        </h2>
        {data.hits.length > 0 && (
          <button
            type="button"
            disabled={analyzeHits.isPending}
            onClick={() => analyzeHits.mutate()}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
          >
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            {analyzeHits.isPending ? "正在分析…" : "分析这批新结果"}
          </button>
        )}
      </div>

      {analysis && data.hits.length > 0 && (
        <div className="mt-2.5 rounded-2xl border-2 border-[var(--accent)] bg-[var(--surface)] p-3 shadow-sm">
          <h3 className="flex items-center gap-2 font-black">
            <Sparkles className="h-5 w-5 text-[var(--accent)]" aria-hidden="true" /> 离线搜集分析
          </h3>
          <div className="mt-2">
            <Markdownish text={analysis} />
          </div>
          <button
            type="button"
            disabled={saveHitsAsTopic.isPending}
            onClick={() => saveHitsAsTopic.mutate()}
            className="mt-2 rounded-full bg-[var(--accent)] px-4 py-1.5 text-sm font-bold compact-btn text-white disabled:opacity-60"
          >
            {saveHitsAsTopic.isPending ? "保存中…" : "存为研究主题（连同这批结果）"}
          </button>
        </div>
      )}

      {data.hits.length === 0 ? (
        <p className="mt-3 rounded-2xl bg-[var(--surface)] p-3.5 text-center text-sm text-[var(--dim)] shadow-sm">
          {data.interests.length === 0
            ? "录入兴趣点并开始离线搜集后，新结果会出现在这里。"
            : "暂时没有新结果，点上面的「开始离线搜集」搜一轮。"}
        </p>
      ) : (
        <ul className="mt-2.5 space-y-2">
          {data.hits.map((hit) => (
            <HitCard key={hit.id} hit={hit} onNotice={props.onNotice} invalidate={props.invalidate} />
          ))}
        </ul>
      )}

      <HistorySection data={data} onNotice={props.onNotice} invalidate={props.invalidate} onSearch={props.onSearch} />
    </section>
  );
}

/* 兴趣点管理弹窗：主界面不列兴趣点列表，点「录入兴趣点」右边的
   「兴趣点管理」弹出这里。每条只显示兴趣点名字、搜索词、想了解什么，
   点其中一项就能编辑已存内容；每条最后有删除按钮（单个删除，无多选）。 */
type InterestEditableField = "title" | "keywords" | "note";

const INTEREST_FIELD_LABEL: Record<InterestEditableField, string> = {
  title: "兴趣点名字",
  keywords: "搜索词",
  note: "想了解什么",
};

function InterestManagerPanel(props: {
  interests: Interest[];
  onClose: () => void;
  onNotice: (s: string) => void;
  invalidate: () => void;
}) {
  const [editing, setEditing] = useState<{ id: number; field: InterestEditableField } | null>(null);
  const [draft, setDraft] = useState("");
  const [editError, setEditError] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  const update = useMutation({
    mutationFn: (args: { id: number; field: InterestEditableField; value: string }) =>
      api.updateInterest(
        args.field === "title"
          ? { id: args.id, title: args.value }
          : args.field === "keywords"
            ? { id: args.id, keywords: args.value }
            : { id: args.id, note: args.value },
      ),
    onSuccess: (_res, args) => {
      setEditing(null);
      setEditError("");
      props.onNotice(`已保存${INTEREST_FIELD_LABEL[args.field]}的修改。`);
    },
    onError: (error) =>
      setEditError(
        `保存失败${error instanceof Error && error.message ? `：${error.message}` : "，请再试一次。"}`,
      ),
    onSettled: props.invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.deleteInterest({ id }),
    onSuccess: () => {
      setConfirmDeleteId(null);
      props.onNotice("兴趣点已删除，已存的内容保留在「已存信息」里。");
    },
    onError: () => props.onNotice("删除失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  const startEdit = (interest: Interest, field: InterestEditableField) => {
    setEditing({ id: interest.id, field });
    setDraft(interest[field]);
    setEditError("");
    setConfirmDeleteId(null);
  };
  const saveEdit = (interest: Interest, field: InterestEditableField) => {
    const value = field === "note" ? draft : draft.trim();
    if (field !== "note" && !value) {
      setEditError(`${INTEREST_FIELD_LABEL[field]}不能为空，填好再保存，或点取消。`);
      return;
    }
    setEditError("");
    update.mutate({ id: interest.id, field, value });
  };

  const fieldRow = (interest: Interest, field: InterestEditableField) => {
    const label = INTEREST_FIELD_LABEL[field];
    const value = interest[field];
    const isEditing = editing?.id === interest.id && editing.field === field;
    if (isEditing) {
      return (
        <form
          key={field}
          className="rounded-xl bg-[var(--bg)] px-3 py-2"
          onSubmit={(e) => {
            e.preventDefault();
            saveEdit(interest, field);
          }}
        >
          <label className="block">
            <span className="text-xs font-bold text-[var(--dim)]">{label}</span>
            <input
              {...(field === "title"
                ? FIELDS.updateInterest.title
                : field === "keywords"
                  ? FIELDS.updateInterest.keywords
                  : FIELDS.updateInterest.note)}
              autoFocus
              aria-label={`编辑兴趣点「${interest.title}」的${label}`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={field === "note" ? "想了解什么（可不填）" : label}
              className="mt-1 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm outline-none compact-input"
            />
          </label>
          {editError && (
            <p role="alert" className="mt-1.5 text-sm font-medium text-red-600">
              {editError}
            </p>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={update.isPending}
              className="rounded-full bg-[var(--accent)] px-4 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
            >
              {update.isPending ? "保存中…" : `保存${label}`}
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(null);
                setEditError("");
              }}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1 text-[13px] font-bold compact-btn"
            >
              取消编辑
            </button>
          </div>
        </form>
      );
    }
    return (
      <button
        key={field}
        type="button"
        aria-label={`编辑兴趣点「${interest.title}」的${label}，当前：${value || "没填"}`}
        onClick={() => startEdit(interest, field)}
        className="flex w-full items-start gap-2 rounded-xl bg-[var(--bg)] px-3 py-2 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-bold text-[var(--dim)]">{label}</span>
          <span
            className={`mt-0.5 block break-words text-sm leading-snug ${
              field === "title" ? "font-black" : ""
            } ${value ? "" : "text-[var(--dim)]"}`}
          >
            {value || "没填，点这里填写"}
          </span>
        </span>
        <Pencil className="mt-1 h-4 w-4 shrink-0 text-[var(--dim)]" aria-hidden="true" />
      </button>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="兴趣点管理"
    >
      <div className="chat-panel max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-[var(--surface)] px-4 pb-safe pt-3 text-[var(--text)] shadow-2xl sm:rounded-2xl sm:pb-4">
        <div className="flex items-center gap-2">
          <h2 className="flex-1 text-base font-black">兴趣点管理 · {props.interests.length} 个</h2>
          <button
            type="button"
            aria-label="关闭兴趣点管理"
            onClick={props.onClose}
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--bg)] text-[var(--dim)]"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        <p className="mt-1 text-[13px] leading-snug text-[var(--dim)]">
          点兴趣点名字、搜索词、想了解什么任意一项，就能编辑已存的内容。
        </p>
        {props.interests.length === 0 ? (
          <p className="mt-3 rounded-2xl bg-[var(--bg)] p-4 text-center text-sm text-[var(--dim)]">
            还没有兴趣点，先关掉这里，在上面录入一个。
          </p>
        ) : (
          <ul className="mt-3 space-y-3">
            {props.interests.map((interest) => (
              <li key={interest.id} className="space-y-1.5 border-b border-[var(--border)] pb-3 last:border-b-0">
                {fieldRow(interest, "title")}
                {fieldRow(interest, "keywords")}
                {fieldRow(interest, "note")}
                {confirmDeleteId === interest.id ? (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <span className="text-[13px] font-bold">
                      确定删除「{interest.title}」？离线搜集箱里它的新结果也会清掉。
                    </span>
                    <button
                      type="button"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate(interest.id)}
                      className="rounded-full bg-red-600 px-3 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
                    >
                      {remove.isPending ? "删除中…" : "确定删除"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="rounded-full border border-[var(--border)] px-3 py-1 text-[13px] font-bold compact-btn"
                    >
                      先不删
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-label={`删除兴趣点「${interest.title}」`}
                    onClick={() => {
                      setConfirmDeleteId(interest.id);
                      setEditing(null);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full border border-red-300 px-3 py-1 text-[13px] font-bold compact-btn text-red-600"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" /> 删除这个兴趣点
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function HitCard(props: { hit: Hit; onNotice: (s: string) => void; invalidate: () => void }) {
  const { hit } = props;
  const save = useMutation({
    mutationFn: () => api.saveHit({ id: hit.id }),
    onSuccess: (res) => props.onNotice(res.message),
    onError: () => props.onNotice("收藏失败，请再试一次。"),
    onSettled: props.invalidate,
  });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dismiss = useMutation({
    mutationFn: () => api.dismissHit({ id: hit.id }),
    onSuccess: () =>
      props.onNotice("已删除这条AI推荐，不留在已存信息里，同一链接不会再被 Muse 推荐存入。"),
    onError: () => props.onNotice("删除失败，请再试一次。"),
    onSettled: props.invalidate,
  });

  return (
    <li className="rounded-2xl bg-[var(--surface)] p-3 shadow-sm">
      <div className="flex items-start gap-3">
        <AvatarBlock handle={hit.handle} source={hit.source} small />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {hit.handle && <span className="mono text-sm font-bold">@{hit.handle}</span>}
            <KindBadge kind={hit.kind} />
            <span className="rounded-md bg-[var(--bg)] px-2 py-0.5 text-xs font-semibold text-[var(--dim)]">
              兴趣点：{hit.interestTitle}
            </span>
            <InsertBadge insertedBy={hit.insertedBy} />
            <ScoreBadge
              relevance={hit.relevance}
              fitScore={hit.fitScore}
              freshnessScore={hit.freshnessScore}
              heatScore={hit.heatScore}
            />
            <span className="text-xs text-[var(--dim)]">
              {INSERT_SOURCE_LABEL[hit.insertSource] ?? "Muse 离线搜集推荐存入"} · 插入于 {fmtInsertedAt(hit.insertedAt)} ·
              在离线搜集箱里，待你确认是否留在已存信息里
            </span>
          </div>
          <a href={hit.url} target="_blank" rel="noreferrer" className="mt-1 block font-bold leading-snug">
            {hit.title}
          </a>
          {hit.snippet && <p className="mt-1 text-[13px] leading-snug text-[var(--dim)]">{hit.snippet}</p>}
          <MediaBlock
            title={hit.title}
            url={hit.url}
            imageUrl={hit.imageUrl}
            videoUrl={hit.videoUrl}
            videoPosterUrl={hit.videoPosterUrl}
          />
          {hit.refineReason && (
            <p className="mt-2 rounded-xl bg-[var(--bg)] px-3 py-2 text-sm leading-relaxed">
              <span className="font-bold text-[var(--accent)]">
                Muse 提炼后留下的
                {hit.fitScore + hit.freshnessScore > 0
                  ? ` · 综合分 ${hit.relevance}（契合 ${hit.fitScore}/40 · 有用 ${hit.freshnessScore}/20 · 热度 ${hit.heatScore}/40）`
                  : hit.relevance > 0
                    ? ` · 贴合度 ${hit.relevance}`
                    : ""}
                ：
              </span>
              {hit.refineReason}
            </p>
          )}
          <p className="mono mt-1 truncate text-xs text-[var(--dim)]">
            {hit.source}
            {hit.publishedLabel ? ` · ${hit.publishedLabel}` : ""}
          </p>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5 border-t border-[var(--border)] pt-2">
        <button
          type="button"
          disabled={save.isPending}
          onClick={() => save.mutate()}
          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
        >
          <Bookmark className="h-4 w-4" aria-hidden="true" /> 认可，收藏留下
        </button>
        <a
          href={hit.url}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] px-3 py-1 text-[13px] font-bold compact-btn"
        >
          <ExternalLink className="h-4 w-4" aria-hidden="true" /> 打开原文
        </a>
        {confirmDelete ? (
          <>
            <span className="self-center text-[13px] font-bold">确定删除？同一链接不会再被推荐存入。</span>
            <button
              type="button"
              disabled={dismiss.isPending}
              onClick={() => dismiss.mutate()}
              className="rounded-full bg-red-600 px-3 py-1 text-[13px] font-bold compact-btn text-white disabled:opacity-60"
            >
              {dismiss.isPending ? "删除中…" : "确定删除"}
            </button>
            <button
              type="button"
              onClick={() => setConfirmDelete(false)}
              className="rounded-full border border-[var(--border)] px-3 py-1 text-[13px] font-bold compact-btn"
            >
              先不删
            </button>
          </>
        ) : (
          <button
            type="button"
            aria-label={`不认可，删除AI推荐「${hit.title}」`}
            onClick={() => setConfirmDelete(true)}
            className="inline-flex items-center gap-1 rounded-full border border-red-300 px-3 py-1 text-[13px] font-bold compact-btn text-red-600"
          >
            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> 不认可，删除这条
          </button>
        )}
      </div>
    </li>
  );
}
