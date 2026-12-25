# Xpert（V2.9）

不用登录 X 的 X 公开信息研究工具，运行在 Muse 的空间（Space）里。界面和说明统一用通用称呼 Muse。

一句话部署（把本仓库地址和下面整句一起发给你的 Muse）：

> 请打开 GitHub 仓库 https://github.com/soonlink007-ui/Xpert ，先通读 README 和仓库里的全部说明文档，再直接用仓库里最新版 Xpert 的现成源码（client/、server/、drizzle/）在我自己的 Muse 账号、Meta 云机上部署最新版 Xpert，不要从零重写、不要分阶段重建；space.json.example 和 package.json.example 改名为 space.json、package.json 后使用，数据只存在我自己的账号里、与别人互不共享。生成后逐项测试：录入一个兴趣点、搜索一次、勾选保存一条、到「已存信息」确认能看到。

## 这是什么

- 不用登录 X，也不用 X 官方 API：通过公开网络搜索查找 X 公开帖子及相关报道，筛选勾选后才存进「已存信息」。
- 搜索区五个选项：全部线索 / 账号动态 / 热门话题 / 中文热点 / 搜X账号。搜一个话题时会展开英文名、缩写、子方向、相关公司/产品/人物和常用话题标签，中英文多组不同角度一起搜。
- 预先录入兴趣点后，可离线提炼搜集：按每个兴趣点的周期、提炼条数上限、发帖时间范围、账号范围等参数搜集，提炼打分（综合分 100 = 契合 40 + 新鲜有用 20 + 感受到的热度 40，热度是公开搜索里反复出现、被多处转载的间接热度，不是 X 官方浏览/转发数），结果先待确认，认可留下、不认可进垃圾桶。
- 关注账号可开「新帖自动入库」；图片和视频只存链接不存文件，有链接就显示缩略图/内嵌播放，拿不到直链就封面图加点击打开原帖。
- 已存信息可按自己的方式筛选、排序、分组查看，并导出为 Excel、Word、PDF 等文档；也可以直接语音跟 Muse 聊天，让 Muse 帮你操作界面、使用已存信息。
- 完整功能说明在 `space.json.example` 的 description 里，界面标题行右边的小问号也能看全部说明。

## 仓库里有什么

只含现成源码，不含任何人的私人数据：没有兴趣点、已存/待确认条目、搜索历史、关注账号、数据库文件（app.db）和账号信息。每个人的数据存在自己 Muse 账号的云机里，互不共享；新生成时从空数据开始。

- `client/` — 前端（React + TypeScript）：`src/App.tsx` 界面，`src/api.ts` 调用服务端，`src/exporters.ts` 导出，`src/theme.css` 主题，`index.html`、`build.mjs`、`tsconfig.json`
- `server/` — 服务端：`src/actions.ts` 全部动作（搜索、保存、离线提炼搜集、确认、导出等），`src/schema.ts` 数据库结构，`tsconfig.json`
- `drizzle/` — 数据库迁移（0001–0015）及 `meta/_journal.json`，只建表结构，不含任何数据行
- `space.json.example` — 空间配置示例（名称、描述、版本 V2.9），改名为 `space.json` 使用
- `package.json.example` — 依赖配置示例，改名为 `package.json` 使用；其中 lucide-react 已由原账号的本机文件路径换成版本号 0.469.0，`@hatch/space-sdk` 是 Muse 空间运行时的标准路径
- `tsconfig.base.json`、`bunfig.toml` — TypeScript / Bun 基础配置
- `AGENTS.md` — 给 Muse 的构建说明
- `.gitignore` — 忽略数据库、构建产物等不应进仓库的文件

## 注意

- 这是需要保存数据的动态空间，不能生成公开分享链接；想让亲友用，把本仓库发给他们，在他们自己的 Muse 账号里生成。
- 后台定时搜集、关注账号新帖检查、待确认提醒属于定时任务，不在源码里：生成后请让你的 Muse 在你自己的账号里另行设定，定时调用 `collectInterests`（离线提炼搜集）、`collectWatchAccounts`（关注账号新帖）、`pendingConfirmations`（待确认提醒）等动作；不设定时，手动点界面按钮同样可用。
- 当前版本 V2.9。
