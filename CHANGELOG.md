# Changelog

## 0.3.15 (2026-12-30)

### English

- **Added: update notes on click** — Click "Update notes" to see what's new in a pending update; click again, press Esc, click outside or scroll the page to close.
- **Added: notes on version tags** — Some plugins publish their notes on a version tag instead of a release page; those notes now show up too.
- **Fixed: blank update notes** — Notes no longer stay empty or say "Not available" when an update is found.
- **Fixed: long notes scroll to the end** — Long release notes can be scrolled all the way down without the window closing.
- **Improved: notes ready before you click** — While checking for updates, details are fetched ahead of time so they appear right away.
- **Improved: faster on a slow network** — When the network route is unavailable, notes load much sooner instead of spinning for a long time.

### 中文

- **新增：点开看更新说明** — 点「更新说明」就能看到这个版本改了什么，再点一下、按 Esc、点外面或滚动页面即可关掉。
- **新增：版本标签上的说明也能看** — 有些插件把更新内容写在版本标签上而不是发布页，现在这些说明也能正常显示。
- **修复：更新说明不再空白** — 查到更新后，说明不再一片空白或提示「未提供」。
- **修复：长说明能滚到底** — 更新内容很长时可以在弹框里一直往下滚，不会一滚就消失。
- **优化：提前备好说明** — 检查更新时顺手把说明取好，点开就能立刻看到，不用干等。
- **优化：网络不顺时更快** — 网络通道不通时不再长时间转圈，说明更快出来。

## 0.3.14 (2026-12-15)

### English

- **Fixed: plugin details on newer DSH versions** — The plugin details dialog no longer fails to open on DSH 0.3.0-rc.1 and newer client builds.

### 中文

- **修复：新版 DSH 下插件详情打不开** — 在 DSH 0.3.0-rc.1 等新版客户端上，「插件详情」不再报错，可正常打开。

## 0.3.13 (2026-12-09)

### English

- **Fixed: export download on Windows** — Exporting plugins on Windows no longer fails with a "failed to download the export package" message; the exported zip now downloads normally.

### 中文

- **修复：Windows 下导出包下载失败** — 在 Windows 上导出插件时不再提示「导出包下载失败」，导出的压缩包可以正常下载。

## 0.3.12 (2026-11-17)

### 中文

- **修复：深色下的下拉菜单** — 排序、检查更新频率和导入策略的下拉菜单跟随主题，不再是刺眼的白底弹层。
- **修复：排序区域抖动** — 切换排序方式时工具栏不再左右跳动，下拉菜单也不会过宽。
- **修复：勾选框** — 勾选框在深色下跟随当前主题显示。
- **修复：更新提示数量** — 右下角数字只统计真正有更新的插件，不再偏多。
- **修复：详情弹框跳动** — 详情弹框加载时不再上下跳动。
- **优化：表面跟随主题** — 更新提示、搜索框和弹框都会跟随当前主题显示。
- **优化：直达可更新插件** — 点右下角更新提示进入插件运维，会直接只显示需要更新的插件。

### English

- **Fixed: dropdowns in dark mode** — The sort, check-frequency and import-strategy menus now follow the theme instead of showing a bright white popup.
- **Fixed: sort toolbar jitter** — Switching the sort order no longer makes the toolbar shift around, and the dropdown is no longer too wide.
- **Fixed: checkboxes** — Checkboxes now match the current theme in dark mode.
- **Fixed: update count** — The number in the lower-right now counts only plugins that actually have an update.
- **Fixed: details dialog jump** — The details dialog no longer bounces while loading.
- **Improved: theme-following surfaces** — The update tip, search box and dialogs now match your current theme.
- **Improved: straight to updates** — Opening Plugin Ops from the update tip now shows only the plugins that need updating.

## 0.3.11 (2026-11-15)

### 中文

- **新增：安装源选择** — 安装弹框可选择默认源、npm 官方源、中国大陆镜像或自定义地址；来源菜单也支持本地目录路径。安装慢或被卡时可切换到更快的源。
- **新增：安装弹框重做** — 整体对齐官方观感，安装按钮移到包名输入框同行右侧、宽度自适应。
- **新增：安装队列重启保留** — 队列历史重启后仍在，失败项保留到手动移除。
- **新增：启动自动检查更新** — 每次启动后台检查一次，有更新时右下角弹出可点击提示，点一下直接跳到插件运维；刷新页面不会重复检查。
- **新增：检查更新频率** — 高级设置里可配置自动检查间隔（默认 6 小时，最低 1 小时，或自定义）。
- **新增：列表多选** — 列表视图表格顶部新增「全选 / 全不选 / 反选」。
- **修复：安装失败原因不可见** — 安装失败时显示真实原因，不再只给笼统提示。
- **修复：安装队列不显示** — 安装时队列不再一直为空、看不到进度（安装其实已在后台进行）。
- **修复：打开面板误弹失败** — 打开安装面板不再把历史遗留的失败记录误报成「刚刚失败」。
- **修复：检查更新时安装按钮被禁用** — 「检查更新」进行中时「安装插件」按钮不再被连带禁用。
- **修复：切换源不回显** — 切换安装源后选择框立即显示所选源。
- **修复：代理失败自动直连** — 代理不可用时安装自动改用直连兜底，不再直接失败。
- **修复：弹层遮挡与多余项** — 安装弹层右侧不再被遮挡，列表视图不再多出「一键展开」。
- **优化：弹框统一玻璃效果** — 详情 / 安装 / 高级设置弹框统一为半透明玻璃并跟随主题（深浅色、壁纸自动适配），点开即呈现、无淡入虚影。
- **优化：列表与整体观感** — 列表改淡磨砂玻璃透底；灰字、按钮、开关与提示卡对比度提升；详情弹框重排，主按钮改实心强调色。

### English

- **New: install source selector** — The install dialog lets you pick a source: default, npm official, mainland-China mirror, or a custom URL; the menu also accepts a local directory path. Switch to a faster source when an install is slow or blocked.
- **New: redesigned install dialog** — Matches the official style, with the install button inline to the right of the input and adaptive width.
- **New: install queue kept across restarts** — Queue history survives a restart; failed items stay until you remove them.
- **New: automatic update check on startup** — Checks once in the background each launch; when updates exist a clickable tip appears in the lower-right, and clicking it jumps straight to Plugin Ops. Refreshing the page never triggers a duplicate check.
- **New: configurable check frequency** — Set the auto-check interval in Advanced settings (default 6 hours, minimum 1 hour, or a custom value).
- **New: multi-select in list view** — Select all / Select none / Invert selection at the top of the table.
- **Fixed: invisible failure reason** — Failed installs now show the real reason instead of a generic message.
- **Fixed: empty install queue** — The install queue no longer stays empty with no progress while an install runs in the background.
- **Fixed: false failure popup on open** — Opening the panel no longer reports a previously failed item as a fresh failure.
- **Fixed: install button disabled during update check** — The "Install plugin" button is no longer disabled while an update check is running.
- **Fixed: source not reflecting** — Switching the install source now shows the chosen source immediately.
- **Fixed: proxy fallback** — Installs fall back to a direct connection automatically when the proxy is unavailable.
- **Fixed: dialog clipping and redundant toggle** — The install dialog is no longer clipped on the right, and the redundant "expand all" no longer shows in list view.
- **Improved: unified glass dialogs** — The details, install, and advanced-settings dialogs share a translucent glass look that follows your theme (light/dark and wallpaper adapt automatically) and appears instantly, with no fade-in.
- **Improved: list contrast and look** — The list uses a light frosted-glass background; text, buttons, toggles and hints have higher contrast; the details dialog is reworked and the primary button is now a solid accent color.

## 0.3.10 (2026-11-14)

### 中文

- **新增：分组 / 列表双视图** — 插件列表可切换「分组」与「列表」两种视图，并可按安装时间或更新时间排序。
- **新增：后台安装队列** — 安装任务在后台依次执行，面板底部显示安装进度与完成通知。
- **新增：插件详情视图** — 点击行内常驻的「详情」按钮，查看插件基本信息并执行操作。
- **新增：仓库与反馈入口** — 页脚提供 GitHub / 反馈入口，详情页可跳转仓库、一键打开系统插件页。
- **新增：安装弹框支持双来源与本地路径** — 安装入口改为分体按钮，支持 npm 包名、GitHub 来源，以及本地目录 / .tgz 文件路径。
- **新增：更新改为原地升级** — 更新时原地替换版本、不卸载插件，失败自动回滚并给出可读的失败原因。
- **修复：代理不通时自动直连兜底** — 面板代理连不上 GitHub 时，更新与安装会自动改用直连重试，不再直接失败；两者都不通时给出明确提示。
- **修复：测试代理如实显示** — 区分「代理可用」与「代理不可用 · 直连可用」，不再把直连成功误报为代理可用。
- **修复：列表行对齐与图标** — 插件描述的缩进与对齐统一，行首图标垂直居中，GitHub 头像稳定显示。
- **修复：工具栏与分组布局** — 工具栏与检查结果在同一行显示，折叠分组时列表不再横向移位。
- **修复：安装弹框细节** — 输入行撑满整行，并补充来源说明与可信提示。
- **优化：详情视图精简** — 详情只保留基本信息与操作，不再内嵌设置项。
- **优化：列表行更简洁** — 行内不再重复显示相对时间，「最新 / 可更新」徽标紧邻「详情」按钮；安装时间仍在详情页查看。
- **优化：整体视觉对齐官方** — 列表、头部布局、详情与安装弹框的视觉与官方插件列表统一。

### English

- **New: grouped / list views** — The plugin list can switch between Grouped and List views, and sort by install or update time.
- **New: background install queue** — Installs run in a background queue with progress and completion notices at the bottom of the panel.
- **New: plugin detail view** — A persistent 'Details' button on each row opens the plugin's basic info and actions.
- **New: repository and feedback links** — Footer links to GitHub / feedback; the detail view can open the repo and jump to the system plugins page.
- **New: install dialog with two sources and local paths** — The install entry is now a split button, accepting npm package names, GitHub sources, and a local directory or .tgz path.
- **New: in-place update** — Updating now replaces the version in place without uninstalling; failures roll back automatically and report a readable reason.
- **Fixed: direct fallback when the proxy fails** — When the proxy cannot reach GitHub, updates and installs retry over a direct connection instead of failing outright, and clearly report when neither works.
- **Fixed: honest proxy test** — Distinguishes 'proxy available' from 'proxy unavailable · direct works', no longer reporting a direct success as a proxy success.
- **Fixed: list row alignment and icons** — Consistent description indentation, vertically centered row icons, and reliable GitHub avatars.
- **Fixed: toolbar and group layout** — Toolbar and check result share one row; collapsing a group no longer shifts the list sideways.
- **Fixed: install dialog details** — The input spans the full row, with source hints and a trust warning.
- **Improved: leaner detail view** — The detail view keeps only basic info and actions, without inline settings.
- **Improved: tidier list rows** — No duplicate relative time in the row; the status badge (latest / updatable) sits next to 'Details', and install time stays on the detail page.
- **Improved: visuals aligned with the official list** — List, header layout, detail and install dialog now match the official plugin list.

## 0.3.9 (2026-11-11)

### 中文

- **新增：可取消排队中的更新** — 更新排队时，点该行的「取消更新」即可在执行前移除。
- **优化：整体界面美化** — 更贴合浅色/深色主题（按钮、列表行、弹层、圆角与分隔线统一）。
- **优化：更新队列进度更直观** — 显示「安装中 x/x」，继续追加时总数即时刷新。
- **优化：高级配置弹框更清爽** — 重复说明收敛到底部一条，保存提示简化为「已保存」。
- **优化：底部恢复入口改名为「其他」** — 更简洁。
- **修复：页签切换时列表闪动** — 在「已安装 / 插件运维」之间来回切换时，插件列表内容不再闪动。
- **修复：按钮上下跳动** — 刷新、测试代理等按钮在状态变化时不再换行跳动。

### English

- **New: cancel a queued update** — While updates are queued, click 'Cancel update' on a row to remove it before it runs.
- **Improved: refreshed look** — The panel now fits light and dark themes better (unified buttons, list rows, dialogs, corner radii and dividers).
- **Improved: clearer queue progress** — Shows 'Installing x/x', and the total updates instantly as you queue more.
- **Improved: cleaner Advanced settings dialog** — Repeated hints are consolidated into a single note at the bottom; save feedback is simplified to 'Saved'.
- **Improved: bottom restore entry renamed to 'Others'** — For brevity.
- **Fixed: content flicker when switching tabs** — The plugin list no longer flickers when switching between Installed and Plugin Ops.
- **Fixed: buttons jumping between rows** — Refresh, Test proxy and similar buttons no longer wrap and jump while their state changes.

## 0.3.8 (2026-11-11)

### 中文

- **修复：单条更新不再卡住其它更新** — 点一个插件的「更新」不再让所有更新操作变灰；更新按点击顺序依次执行，运行中还能继续点其它插件排到后面。
- **优化：更新「插件运维」自身更稳妥** — 它仍排在最后更新，之后点其它更新也不会再加入；面板重新加载时不会有待更新项丢失。
- **新增：进入面板时的两个默认开关** — 高级配置可设置打开插件运维时自动勾选「只看可更新」，或自动检查一次更新；均默认关闭，刚检查过不会重复发起。
- **新增：过期的批量通知自动清理** — 重启应用或距上次批量操作超过 12 小时后，分组末尾的安装进度与结果通知自动消失；需要撤销时仍可展开入口恢复批量前的配置。
- **优化：安装完成后给明确引导** — 从 GitHub 或本地安装插件后，按结果提示「需重启后生效」或「已生效、可刷新页面」。

### English

- **Fix: updating one plugin no longer disables the others** — Clicking 'Update' on one plugin no longer greys out every other update action; updates now run in click order, and you can keep adding plugins while they run.
- **Improved: self-updates are safer** — Updating the Plugin Ops console itself still runs last, and no further updates join that round, so none are lost when the panel reloads.
- **New: two on-open defaults** — Advanced settings can now tick 'Only updatable' or run an update check automatically when the panel opens; both are off by default, and a recent check is not repeated.
- **New: stale batch notices clear themselves** — After an app restart, or once a batch is over 12 hours old, the install progress and result notices at the bottom of the groups disappear automatically; an expandable entry still lets you restore the pre-batch configuration.
- **Improved: clear guidance after installing** — Installing from GitHub or a local path now says whether a restart is needed for full effect, or that it is already live and the page can be refreshed.

## 0.3.7 (2026-11-09)

### 中文

- **新增「忽略更新」** — 行内新增「忽略」按钮，点击后选择「仅忽略此版本」或「忽略此插件」，选完立即生效；npm 与 GitHub 来源的插件可用。
- **单独「已忽略」分组** — 被忽略的插件集中到新分组，行内可单独「恢复」，组头可一键「恢复全部」；分组为空时自动隐藏。
- **批量忽略所选** — 勾选多个插件后点「忽略所选」，同样选择按版本或按插件忽略。
- **忽略当前版本不耽误后续新版本** — 只忽略本次发现的新版本，之后出现更新的版本时会重新提醒。
- **忽略后统计与筛选同步** — 被忽略的插件不再计入「可更新」数量，也不会出现在「只看可更新」里，各来源分组数量与总数保持一致。

### English

- **Ignore updates** — A new per-row 'Ignore' button offers 'Ignore this version only' or 'Ignore this plugin'; the choice takes effect immediately. Available for npm- and GitHub-sourced plugins.
- **Dedicated 'Ignored' group** — Ignored plugins gather in their own group; restore one from its row or all at once from the group header, and the group hides itself when empty.
- **Batch ignore** — Select multiple plugins and click 'Ignore selected', with the same version-or-plugin choice.
- **Later releases still reach you** — Ignoring a version only suppresses that release; a newer release brings the plugin back to the updatable list.
- **Counts and filters stay in sync** — Ignored plugins no longer count as updatable or appear under 'Only updatable', and the source-group counts match the total.

## 0.3.6 (2026-11-08)

### 中文

- **高级配置新增「默认折叠分组」** — 打开插件运维面板时可按开关自动折叠所有来源分组，默认关闭。
- **弹框行为与系统一致** — 高级配置、确认、导出、导入弹框现在都带遮罩，点空白处或按 Esc 自动关闭，键盘焦点锁在弹框内，打开时背景页面不可操作。
- **更新按钮改为绿色** — 行内「更新」与批量「更新所选」按钮改为绿色，和检查更新等操作一眼区分。
- **进度更醒目** — 批量更新等操作进行中的进度改用主题色并带动效，更显眼。
- **修复：清空结果台账后会复活** — 点「清空」后，刷新或重新打开面板都不会再把旧台账弹回来。
- **修复：「需重启」提示更准确** — 对不受热更新管理的插件明确提示需整机重启；重启之后提示「已随重启生效」，不再反复要求重启。

### English

- **New: collapse groups by default** — An option in advanced settings collapses every source group automatically when the plugin ops panel opens; off by default.
- **Dialogs behave like native modals** — The advanced settings, confirm, export and import dialogs now use a dimmed backdrop, close on an outside click or Esc, keep keyboard focus inside the dialog, and block interaction with the page behind.
- **Green update buttons** — The per-row "Update" button and the batch "Update selected" button are now green, easy to tell apart from check-for-updates and other actions.
- **More visible progress** — In-progress batch updates now show the progress in the theme color with an animation, so it stands out.
- **Fix: clearing the result list now sticks** — After clearing the batch result ledger, it no longer reappears when you refresh or reopen the panel.
- **Fix: accurate "restart required" hint** — Plugins that are not hot-reloadable are clearly flagged as needing a full restart; once restarted, the panel says the changes have taken effect instead of asking to restart again.

## 0.3.5 (2026-11-07)

### 中文

- **新增从本地安装** — 直接把开发中的插件目录装进当前环境试用，不必先发版；目录以软链方式安装（改完源码重启 dsh web 即生效），本地 .tgz / .tar.gz 也能装。
- **检查更新自动带上 GitHub 认证** — 之前所有 GitHub API 请求都是匿名的（每小时仅 60 次），出口 IP 一用满就 `HTTP 403 API rate limit exceeded`。现在会自动读取本机 `gh auth token`（或 env `GITHUB_TOKEN`/`GH_TOKEN`）作为 Bearer 认证，额度提升到 5000 次/小时；取不到 token 时才退回匿名。
- **面板代理不再被系统配置抢走** — 配了代理后，GitHub 检查更新与从 GitHub 安装的每一条 git 命令都显式带上这个代理地址；机器上残留的旧代理配置（全局 `http.proxy`，以及针对 GitHub 的 URL 段级 `http.https://github.com/.proxy`）都不会再劫持到请求；全程不修改你的任何全局配置。
- **连通性测试智能降级直连兜底** — 面板代理探测失败时（典型场景：机器已启用 TUN/透明代理，面板 HTTP 代理会与系统代理叠加成「双重代理」导致 TLS 握手不稳），自动回退到「清空残留代理的直连」再测一次，任一链路通即判通过；未配置面板代理时直接用清残留的直连测。
- **修复测试卡一分钟** — git 超时后其 helper 子进程仍持有管道、Node 的 close 事件迟迟不触发，导致测试挂起；现在超时后立即 SIGTERM、1.5s 后 SIGKILL 并兜底返回，最坏耗时封顶。
- **高级配置更清爽** — 去掉几段说明文字，代理区只保留结果本身。

### English

- **New: install from a local path** — Try a plugin straight from its working directory before publishing; a directory is linked (edit the source, restart dsh web, it takes effect), and local .tgz / .tar.gz files work too.
- **New: update checks authenticate to GitHub** — Previously every GitHub API request was anonymous (only 60 requests/hour), so once the egress IP hit the cap you would get `HTTP 403 API rate limit exceeded`. It now automatically reads the local `gh auth token` (or env `GITHUB_TOKEN`/`GH_TOKEN`) as a Bearer credential, raising the limit to 5000/hour, and only falls back to anonymous when no token is available.
- **The panel proxy now wins** — Once a proxy is configured, every git command behind GitHub update checks and installs explicitly carries that proxy address; leftover proxy settings on the machine (both the global `http.proxy` and the GitHub URL-section `http.https://github.com/.proxy`) can no longer hijack the request, and no global configuration is modified.
- **New: the connectivity test falls back to a direct connection** — When probing the panel proxy fails (typical case: the machine already runs a TUN/transparent proxy, so adding the panel HTTP proxy creates a double proxy that destabilises TLS handshakes), the test retries with a direct connection that clears any leftover proxy; passing either path counts as OK.
- **Fix: the test no longer hangs** — After a git timeout its helper subprocess keeps the pipes open so Node's close event fires very late, hanging the test; the test now SIGTERMs immediately, SIGKILLs after 1.5s and resolves as a fallback, so the worst case is bounded.
- **Cleaner advanced settings** — A few explanatory paragraphs are gone; the proxy section now shows results only.

## 0.3.4 (2026-11-07)

### 中文

- **修复检查更新失败** — npm 插件的检查更新改为直连，不再受系统或面板中的代理设置影响；GitHub 检查更新与安装仍使用面板配置的代理。
- **代理设置更可靠** — 修复部分环境下 GitHub 安装未使用面板所配代理、仍连接旧代理地址的问题。
- **连通性测试聚焦 GitHub** — 只验证所配代理到 GitHub 检查更新与安装这两条链路，并在结果中显示当前使用的代理地址。
- **本插件可随批量更新升级** — 插件运维自身重新参与批量更新，且始终排在最后执行；更新前明确提示面板会重新加载，其余插件不受影响。

### English

- **Fixed update checks** — npm plugin checks now use a direct connection and are no longer affected by system or panel proxy settings; GitHub checks and installs still use the configured proxy.
- **More reliable proxy settings** — GitHub installs now honour the proxy configured in the panel even when another proxy is preset on the machine.
- **Connectivity test focused on GitHub** — checks only the two GitHub paths through the configured proxy and shows the proxy address in use.
- **Self-update in batch operations** — the Plugin Ops console can be updated together with other plugins, always last; a clear notice explains that its panel will reload while other plugins are unaffected.

## 0.3.3 (2026-11-07)

### 中文

- **代理只服务 GitHub** — 配置后，仅 GitHub 检查更新与从 GitHub 安装走该代理；npm 检查更新与依赖下载保持直连。留空则跟随系统代理，地址不带前缀会自动补齐。
- **支持需要账号密码的代理** — 账号与密码单独填写，密码不回显、不出现在面板数据中，配置文件仅本人可读写。
- **一键测试连通性** — 验证 GitHub 检查更新与安装链路并逐条给出结果，npm 作为直连基线一并检查；显示真实等待时长，重复点击不会重复发起检查。
- **安装过程可见** — 从 GitHub 安装时显示当前阶段与安装输出，可中途取消；成功或失败结果直接显示在按钮旁。
- **安装地址更宽容** — 支持带或不带 github: 前缀、完整链接、版本标签与提交号；列表中可复制可直接安装的名称，也能打开仓库页面。
- **高级配置** — 设置改为二级弹框并按功能分区；新增一键折叠或展开全部插件分组，批量结果可一键清空。
- **慢代理下更稳定** — 改善代理较慢时 GitHub 安装的成功率，以及等待期间的反馈。

### English

- **Proxy for GitHub only** — When configured, the proxy is used only for GitHub update checks and GitHub installs; npm update checks and dependency downloads stay direct. Leave it empty to follow the system proxy; a missing scheme is added automatically.
- **Authenticated proxies** — Username and password have their own fields; the password is never echoed or sent back to the panel, and the config file is owner-only.
- **One-click connectivity check** — Verifies the GitHub update-check and install paths with per-target results, with npm as a direct-connection baseline; shows the real elapsed time and ignores repeated clicks while a check is running.
- **Visible install progress** — GitHub installs show the current stage and live install output, can be cancelled, and report success or failure right next to the button.
- **More flexible install addresses** — Accepts addresses with or without the github: prefix, full URLs, tags and commit SHAs; each plugin can copy an installable name and open its repository page.
- **Advanced settings** — Settings moved into a dialog with clearly separated sections, plus one-click collapse/expand for all plugin groups and a clear button for batch results.
- **Better behaviour on slow proxies** — GitHub installs are more reliable through slow proxies, with clearer feedback while waiting.

## 0.3.2 (2026-11-05)

### 中文

- **npm 页面改成中英双语** — README 合并成一份，英文在前、中文在后，顶部可一键切换语言
- **不再有单独的英文文件** — 原英文独立文件改为指向主 README 的入口，两份内容不会再各自漂移

### English

- **Bilingual README on npm** — the README is now a single file with English first and Chinese below, with a language switch at the top
- **No more separate English file** — the standalone English file is now a pointer into the main README, so the two versions can no longer drift apart

## 0.3.1 (2026-11-05)

### 中文

- **已上架 npm** — 现在可以直接用 `dsh plugin add dsh-plugin-keeper` 安装；npm 页面展示完整双语 README 与面板截图
- **npm 页面图片正常显示** — 面板截图在 npmjs.com 上正常渲染，不再是破图

### English

- **Available on npm** — the plugin is now installable with `dsh plugin add dsh-plugin-keeper`; the npm page carries the full bilingual README and the panel screenshot
- **Panel screenshot on the package page** — the screenshot now renders on npmjs.com instead of showing a broken image

## 0.3.0 (2026-11-02)

### English

- **Export selected plugins**: a new "Export selected" button next to "Uninstall selected" produces a portable zip package (one `npm pack` tarball per plugin, plus a manifest and an `INSTALL.md` with ready-to-run install commands)
- The export dialog lets you toggle "also export the matching plugin configuration" and pick individual configuration items: profile `cordis.patch.yml` fragments (exact, matched by plugin name), standalone config files under `$DSH_HOME` (heuristic, each item labelled with its confidence), and plugin-declared `dsh.dataDirs`
- Exported packages never carry credential files; items that look like credentials are listed in the dialog but never packaged
- The export package is downloaded through a loopback-only HTTP route (peer address + `Host` header must both be loopback)
- **Import package**: an "Import package" button sits right after "Export selected"; choose a zip and the plugin pre-checks it before touching anything
  - **Compatibility pre-check** mirrors the host's own gate (`evaluatePluginCompatibility`): `engines.dsh` decides alone, otherwise every `@deepseek-ai/dsh*` peer must match; `workspace:` peers count as the current runtime; the profile's `compatibility.json` exemptions are honoured
  - Incompatible plugins are skipped by default and reported with the exact unmet requirement
  - **Conflict handling** per item: same-name-already-installed (keep local / use the package / skip), profile config fragment (keep local / use the package), standalone config file (keep local / use the package)
  - Configuration is written with line-level text edits, so your hand-edited `cordis.patch.yml` keeps its comments and formatting
  - A config snapshot is taken before anything is overwritten and stays restorable in-page
  - "Import configuration only" installs no plugins at all
- **Display location setting**: the panel now lives only in the sidebar Plugins tab by default; a new switch in "Check settings" can also show it as a Settings section (applies after re-entering the page)
- The group collapse arrow is now an inline SVG triangle at a readable size and contrast, with a hover hint
- Packaged plugins that carry lifecycle scripts (`prepare` / `prepack`) are staged in a temp directory with `scripts` stripped before packing — without this, `npm pack` fails on packages such as `dsh-config-manager` and `billion-context`
- **Plugin search**: a search box in the toolbar (next to the "Updatable only" filter) narrows the inventory by package name, description, version or source repository; typing filters automatically after a short pause, matched parts are highlighted in yellow, and the counter shows how many matched

### 中文

- **导出所选插件**：「卸载所选」右侧新增「导出所选」按钮，产出可移植的 zip 导出包（每个插件一个 `npm pack` tarball + manifest + 带安装命令的 `INSTALL.md`）
- 导出弹框可勾选「同时导出插件对应配置」，并逐项选择：profile `cordis.patch.yml` 配置片段（按插件名精确匹配）、`$DSH_HOME` 下的独立配置文件（启发式，逐项标注置信度）、插件自述声明的 `dsh.dataDirs`
- 导出包不含凭据文件；疑似凭据的文件在弹框里列出但不会被打包
- 导出包通过 loopback 专用 HTTP 路由下载（peer 地址与 `Host` 头都必须是 loopback）
- **导入所选**：「导出所选」右侧新增「导入所选」，选 zip 后先做导入预检，确认后才动任何东西
  - **兼容性预检**复刻宿主官方闸门（`evaluatePluginCompatibility`）：`engines.dsh` 说了算，否则每个 `@deepseek-ai/dsh*` peer 都要满足；`workspace:` peer 视为当前运行时；profile 的 `compatibility.json` 豁免表生效
  - 不兼容的插件默认跳过，并如实写明未满足的要求
  - **冲突逐项可选**：同名已装（保留本机 / 以导出包为准 / 跳过）、profile 配置片段（保留本机 / 以导出包为准）、独立配置文件（保留本机 / 以导出包为准）
  - 配置写入走行级文本编辑 —— 你手改的 `cordis.patch.yml` 的注释与格式原样保留
  - 覆盖前自动做配置快照，页内可一键恢复
  - 支持「仅导入配置」：完全不装插件
- **显示位置设置**：面板默认只在侧栏「插件」页签显示；「检查设置」里新增开关可同时显示在设置页（重新进入页面后生效）
- 分组收纳图标改为内联 SVG 三角（尺寸与对比度可读），并带悬停提示
- 带生命周期脚本（`prepare` / `prepack`）的插件改为「临时目录 + 剥离 scripts」后再打包 —— 否则 `npm pack` 会在 `dsh-config-manager`、`billion-context` 这类包上失败
- **插件搜索**：工具栏新增搜索框（与「只看可更新」并列），按 包名 / 简述 / 版本 / 来源仓库 检索；输入停顿约 0.2 秒自动筛选，命中文本黄色高亮，并显示命中数 / 总数

## 0.2.0 (2026-10-24)

### English

- Added one-click update check: npm plugins via the registry with `engines.dsh` compatibility pre-check; GitHub plugins via releases with tag fallback; GitHub API goes through a configurable in-page proxy
- Added multi-select batch operations: batch update / enable / disable / uninstall, with disable and enable applied hot; batch runs are preceded by an automatic profile config snapshot (last 10 kept) restorable in-page
- Added a result ledger per batch run: success / restart-required / failed / skipped counts with per-item reasons
- Added GitHub installs: `owner/repo`, `github:owner/repo#tag` or a GitHub URL; failure reasons are echoed in full
- Added a "Plugin Ops" tab in the official sidebar Plugins panel, sharing the same data as the settings tab
- Update states persist across restarts and show the time of the last check

### 中文

- 新增一键检查更新：npm 插件查 registry 并做 `engines.dsh` 兼容预判；GitHub 插件查 releases（tag 兜底）；GitHub API 走页内可配置代理
- 新增多选批量操作：批量更新 / 启用 / 停用 / 卸载，停用与启用热生效；每次批量前自动快照 profile 配置（保留最近 10 份），页内一键恢复
- 新增结果台账：每轮批量输出 成功 / 需重启 / 失败 / 跳过 计数与逐项原因
- 新增 GitHub 直装：`owner/repo`、`github:owner/repo#tag` 或 GitHub 链接；失败原因完整回显
- 官方侧栏「插件」面板新增「插件运维」页签，与设置页共享数据
- 检查结果跨重启持久化并显示上次检查时间

## 0.1.0 (2026-10-24)

### English

- Initial release: source-grouped plugin inventory (official / npm / GitHub / local) in a settings tab, with per-row version, source badge, description and running state; official plugins read-only; theme and locale follow the host

### 中文

- 首个版本：设置页「插件运维」页签，按 官方 / npm / GitHub / 本地 来源分组盘点插件，行内展示版本、来源徽标、简述与运行状态；官方插件只读；主题与语言跟随宿主
