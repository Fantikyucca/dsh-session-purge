# @fantikyucca/dsh-session-purge · 会话删除

删除 DeepSeek Harness 左侧会话列表里的会话：右键菜单点“删除会话” → 确认 → 真正从磁盘删除，
不是只从列表里隐藏。另带一个给模型用的 `session_cleanup` 工具，可按“超过 N 天没动过”批量清理旧会话
（默认只预览，确认后才删），适合清掉不想被别人看到的敏感对话。

## 功能

- 会话行右键菜单底部新增「删除会话」（danger 样式，和置顶/重命名/分叉/归档/归档会话同一套菜单）。
- 二次确认弹窗，显示会话标题，默认焦点在“取消”上。
- 真实删除：删除 `~/.dsh/sessions/<项目>/<会话ID>/` 整个目录（会话记录、投影缓存、附件引用一并消失）。
- 正在运行的会话默认拒绝删除，提示“正在运行”；会话已经不存在时提示并顺手刷新列表。
- `session_cleanup(olderThanDays, confirm)` 工具：按会话目录最后修改时间筛选，`confirm: true` 才真正删除；
  正在运行的会话自动跳过。

**没有回收站**：删除即不可恢复（这正是清敏感内容要的效果）。需要保留就先导出/归档。

## 安装

本地目录安装（开发态）：

```text
plugin_manager install_bundle  target: file:C:/path/to/dsh-session-delete
```

或者发布到 npm 后：`dsh plugin add dsh-session-delete`（或插件市场里点安装）。

安装后刷新一次页面（Ctrl+R），右键任意会话行即可看到「删除会话」。

## 作为 profile bundle

`cordis.patch.yml` 会往 profile 根插入一行：

```yaml
- insert:
    - id: session-delete
      name: dsh-session-delete
```

卸载用 `plugin_manager remove_bundle`，会同时移除这一行。

## 发布到插件市场

插件市场用的是「索引文件 + npm 包」模式，不需要把代码交给官方仓库：

1. 把包发布到 npm（`npm publish`，公开包）。
2. 写一个索引 JSON（`format: 1`），放在任意可访问的 HTTP(S) 地址上（GitHub Pages、gist raw、Cloudflare Pages、自建服务器都行），例如：
   ```json
   {
     "format": 1,
     "title": "我的插件集",
     "plugins": [
       {
         "name": "dsh-session-delete",
         "title": "Session Delete",
         "description": "Right-click delete + 30-day cleanup for local sessions.",
         "versions": [
           { "version": "0.1.0", "publishTimestamp": 1765000000, "source": { "type": "npm" } }
         ]
       }
     ]
   }
   ```
   注意：`metadata.category` / `metadata.labels` 里用到的 id 必须先在该索引的 `metadata.categories` / `metadata.labels` 里声明，否则校验不通过；不确定就整段 `metadata` 省略。
3. 用户在插件市场「发现」(Discover) 里添加这个索引 URL，即可浏览、安装、升级。
4. 索引里的 `icon` 可以是相对索引地址的图片 URL 或 `data:image/...;base64,...`（≤32KiB）。
5. 如果不想发 npm，也可以把代码放进 GitHub 仓库并使用 git 源：
   ```json
   "source": { "type": "git", "url": "https://github.com/you/dsh-session-delete", "commit": "<40位commit SHA>" }
   ```
   安装时会转成 `git+https://...#<commit>`。GitHub 只是可选的代码托管，不是进市场的必要条件。

## 兼容性

- DSH `>= 0.2.2-rc.5`。
- 宿主端用 `ctx.get('sessionPersistence').root` 定位会话目录（`DSH_HOME` 或 `~/.dsh/sessions`）。
- 客户端只用 `contextMenus` / `sessions` / `locale` 三个客户端服务和原生 DOM，不依赖 primitives 的 React 组件。

## 收录声明

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。