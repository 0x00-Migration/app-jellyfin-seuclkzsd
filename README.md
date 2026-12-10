# Jellyfin for Dopame OS

把媒体服务器 [Jellyfin](https://jellyfin.org) 打包成一个 Dopame OS 应用：窗口里是 Jellyfin 自己的网页客户端，窗口背后是随包的 Jellyfin 服务端（.NET 程序）和 ffmpeg，由一个很薄的 Bun 后端拉起。不依赖机器上已有的任何 Jellyfin，不占用 8096 端口，数据全部在应用自己的数据目录里。

Jellyfin running as a Dopame OS app: Jellyfin's own web client in the window, the bundled Jellyfin server and ffmpeg behind it, started by a thin Bun backend.

## 安装

在 Dopame OS 上（系统自带 `git`、`bun`、`acdev`、`curl`、`tar`、`xz`；需要联网）：

```sh
git clone https://github.com/0x00-Migration/app-jellyfin-seuclkzsd.git
cd app-jellyfin-seuclkzsd
bun install      # 装依赖，并按固定版本和 SHA-256 下载 Jellyfin、ffmpeg 和 6 个库（共约 160 MB）到 vendor/
acdev install    # 构建并安装到 ~/.local/share/acde/packages/jellyfin
```

然后在桌面的“应用”里点 **Jellyfin**。第一次打开会看到“正在启动 Jellyfin 媒体服务器…”，约 10～20 秒后进入设置向导（首次启动要建数据库；以后每次打开约 10 秒）。

`bun install` 下载的东西来自：`repo.jellyfin.org`（Jellyfin 12.4）、GitHub Releases（jellyfin-ffmpeg 8.1.3-2）、`deb.debian.org`（库；失败时退到 `snapshot.debian.org`）。版本、地址和校验值都写在 [`scripts/fetch.ts`](scripts/fetch.ts) 里；已经下好的不会重复下载。

也可以直接用仓库 Actions 里那次构建的产物（`package-<提交号>`）：解压到 `~/.local/share/acde/packages/jellyfin/`（使 `package.json` 在这个目录下）即可。zip 会丢掉可执行位，应用启动时会自己补上；补不上时窗口里会写明要对哪个文件执行 `chmod +x`。

卸载：`acdev uninstall jellyfin`。应用数据在 `~/.local/share/acde/apps/jellyfin/`（Jellyfin 的配置、数据库、缓存、日志，以及示例片库），卸载时默认保留。

## 原项目

| 部分 | 地址 | 版本 | 许可证 |
| --- | --- | --- | --- |
| Jellyfin 服务端 | https://github.com/jellyfin/jellyfin | v12.4（提交 `83d0d0e7`），子模块 `upstream/jellyfin` | GPL-2.0 |
| Jellyfin 网页客户端 | https://github.com/jellyfin/jellyfin-web | v12.4（提交 `0a580ce8`），子模块 `upstream/jellyfin-web` | GPL-2.0 |
| jellyfin-ffmpeg | https://github.com/jellyfin/jellyfin-ffmpeg | 8.1.3-2（portable linux64 gpl 版） | GPL-3.0 |

随包的是这三个项目官方发布的 linux-x64 成品（服务端的发布包里已经带了构建好的网页客户端），没有重新编译；两个子模块固定在同一个标签上，供对照源码。本仓库的适配层代码同样以 GPL-2.0 发布，见 [LICENSE](LICENSE)；其余随包内容的许可证见 [NOTICE.md](NOTICE.md)。

## 改了什么

没有改 Jellyfin 的源码，所以 `patches/` 里没有补丁（见 [patches/README.md](patches/README.md)）。改动分三处：下载时对成品做的一处改写、后端适配层 `src/`、注入到页面里的脚本和样式 `public/acde-page/`。每条都是在真实的 Dopame OS 上遇到问题后加的。

| 改了什么 | 为什么 | 在哪 |
| --- | --- | --- |
| 后端入口拉起 Jellyfin：数据、配置、缓存、日志都指到应用数据目录；Jellyfin 监听应用套接字目录里的 `jf.sock`；它必开的 HTTP 端口改成 127.0.0.1 上随机的空闲端口；关掉局域网发现和远程访问 | 独立运行，不写安装目录，不和别的程序抢 8096 | `src/server.ts` |
| 把 `jellyfin`、`ffmpeg`、`ffprobe` 三个程序 ELF 头里的动态加载器路径，从 `/lib64/ld-linux-x86-64.so.2` 原地改成 `/tmp/jellyfin-acde/ld.so`；后端启动时把这个路径链接到系统真正的加载器，并把系统的库目录加进 `LD_LIBRARY_PATH` | Dopame OS 的应用沙箱里没有 `/lib64/ld-linux-x86-64.so.2`，普通 Linux 程序一启动就报 “No such file or directory” | `scripts/fetch.ts`（`patchLoader`）、`src/server.ts`（`prepareLoader`） |
| 随包带 ICU 72 和 fontconfig（连同 freetype、expat、libpng、brotli），取自 Debian 12 的软件包 | Dopame OS 没有这些库：没有 ICU，.NET 直接退出；没有 fontconfig，Jellyfin 不能缩放海报 | `scripts/fetch.ts`、`vendor/lib` |
| 后端启动时在应用私有的家目录里建 `~/.local/share/gstreamer-1.0/plugins`，链接到系统的 GStreamer 插件目录 | Dopame 用 GStreamer 播放 `<video>`，系统里有解码插件，但沙箱里的页面进程找不到，任何文件都报 “qtdemux is missing” | `src/server.ts`（`prepareMediaPlugins`） |
| 网页客户端由后端在应用根路径 `/` 直接提供（静态文件），其余请求转发给 Jellyfin | 窗口入口是 `/`；Jellyfin 自己会把 `/` 重定向到 `/web/`，而运行时跟随重定向后页面地址不变，相对路径的资源全部 404 | `src/server.ts`（`serveStatic`） |
| 页面连接先进一个字节中继，再到 HTTP 服务；空闲连接不超时；不回 304 | 运行时每个请求一条连接、读得慢时，Bun 的 HTTP 服务关连接偶尔早于数据送完，页面丢样式或脚本；304 会被运行时当成坏响应 | `src/server.ts` |
| 服务端没起来之前不启动网页客户端：`index.html` 末尾加一个由后端按住的脚本，期间显示“正在启动…”；启动失败时显示原因和“重试” | Jellyfin 启动要约 10 秒，网页客户端等不了那么久，会停在“服务器不可用” | `public/acde-page/notice.js`、`src/extra.ts` |
| 把网页客户端的整页刷新（向导结束、重置密码后）换成页内跳转；第三处刷新在“服务器不匹配”页上，页内跳转救不了它，改为不让那一页出现（见下面“已不存在的服务器”一行） | 在 Dopame 里整页刷新会重启应用后端，刷新出来的页面拿不到脚本，停在空白 | `public/acde-page/guard.js` |
| 中日韩字体按界面语言加载：主样式表去掉约 1100 个 Noto Sans CJK 子集的声明，每个语种一份单独的样式表 | 浏览器按需下载字体子集，Dopame 的渲染器会一次全下（1100 个请求、26 MB），启动慢且有请求失败 | `src/fonts.ts`、`public/acde-page/fonts.js` |
| 一条样式：主题背景层 `z-index: -1` | Dopame 的渲染器把这层画在登录页内容之上，登录页只剩一个复选框，点击也落在背景上 | `public/acde-page/compat.css` |
| 给没有名字的图标按钮、滑块补 `aria-label`，给自绘的复选框和单选框补角色与勾选状态 | 见下面“总管能操作” | `public/acde-page/names.js` |
| 启动时丢掉“已不存在的服务器”的登录记录：页面的第一个脚本拿 Jellyfin 数据目录里的服务器编号去对网页客户端存的记录，对不上的删掉 | 应用数据被清空（或重装）而页面存储还在时，网页客户端会停在“服务器不匹配”页，它的出路“仍要连接”靠整页刷新，在这里不起作用；这个应用只连自带的服务端，编号对不上的记录一定已失效 | `src/extra.ts`、`src/server.ts` |
| 播放器：暂停时控制条一直显示；画面本身是一个有名字的按钮（“画面（播放中）：点击暂停并显示播放控件”/“画面（已暂停）：点击继续播放”），按下去的效果就是网页客户端原有的“点击画面”；暂停时左上角有“跳到时间”输入框和“跳转”按钮 | 控制条在鼠标不动 3 秒后隐藏，不会移动鼠标的使用者（读屏、总管）这时找不到任何可按的东西 | `public/acde-page/player.js` |
| 启动 Jellyfin 时设 `DOTNET_OPENSSL_VERSION_OVERRIDE=4` | Jellyfin 自带的 .NET 按名字找 OpenSSL 3 及更早的库；只有 OpenSSL 4 的系统上它一个也找不到。设了以后先找 `libssl.so.4`，找不到再按原来的顺序找。在有 OpenSSL 3 的 dopameos-20261205 上验证过设了以后 HTTPS 照常（能取到插件目录）；只有 OpenSSL 4 的系统上没有验证过 | `src/server.ts` |
| 网页客户端的“下载”：改为由后端把这个条目的文件复制一份到用户的“下载”文件夹，重名时加编号，完成后页面提示文件名；仍按 Jellyfin 的规则，只有“允许下载媒体”的用户能用 | 网页客户端靠按一个 `<a download>` 链接来下载，Dopame 的窗口没有下载管理，按了没有任何反应 | `public/acde-page/features.js`、`src/features.ts` |
| 播放器的“全屏”按钮：改为让应用窗口进入、退出全屏；Esc 或离开播放器也会退出 | 页面没有 Fullscreen API，这个按钮原本没有效果 | `public/acde-page/player.js` |
| 去掉数字输入框上的 `pattern` 属性 | HTML 里数字输入框的 `pattern` 没有意义，浏览器不看它；Dopame 的渲染器会按它校验，于是 `pattern="[0-9]*"` 的框填 1.5 这样的值时表单存不了 | `public/acde-page/names.js` |
| 大文件分段直放：超过 70 MB、本来可以直接播放的视频，改为一段一段给页面。后端改写 Jellyfin 对“这个条目怎么播”的回答，让播放地址指向 `/acde/window.mp4`，它用随包的 ffmpeg 从请求的位置起切出不超过约 48 MB 的一段（只复制音视频流，不重新编码）。网页客户端把它当作“从某个位置开始的流”：显示的时间是整部影片的时间，拖动进度时向后端要新的一段；一段快播完时页面自动要下一段，中间停顿一两秒 | Dopame 的页面要把 `<video>` 请求的整个回答读进内存才开始播放（它只发一个不带 Range 的请求），文件越大越占内存、开播越慢。在 dopameos-20261205 上、应用内存上限还是默认的 1 GiB 时实测：75 MB 的文件 2 秒开播，91 MB 和 107 MB 的文件播不出来，几分钟后整个应用因为超出内存上限被系统结束；后端自己送出 107 MB 只要 0.4 秒，所以不是传输慢。上限提到 4 GiB（见下一行）之后，没有再测不分段时能播多大的文件，分段的做法保留 | `src/features.ts`、`src/server.ts`、`public/acde-page/film.js`、`public/acde-page/player.js` |
| 配置里设 `"heapMb": 1024` | 应用整个沙箱（后端、Jellyfin 服务端、ffmpeg、页面）的内存上限是 `heapMb` 的 4 倍，不写时是 1 GiB；Jellyfin 约 450 MB、页面约 350 MB，几乎占满。设了以后上限是 4 GiB（在虚拟机上看到 `MemoryMax` 从 1073741824 变成 4294967296） | `acde.config.jsonc` |
| 首页里写进一小段内联脚本（看门狗）：记下首页点名的每个脚本是否送到；连续 10 秒没有新的脚本送到、而还有没送到的，就把缺的按顺序重新请求一遍（最多 3 次）；仍然不行就在窗口里写明“请关闭窗口重新打开” | 在 dopameos-20261205 上，应用启动偶尔（今天约 80 次启动里遇到 4 次）停在空白窗口：页面收到了首页，但首页里的脚本只执行了前面零个或一个，后面的一直没有送到。没有找到原因，也无法按需复现。已确认正常启动时它不会动作（35 个脚本全部记为送到）；在 dopameos-20261209-1 上 30 次启动里遇到 1 次真正卡住的，它把页面救了回来（见下面“验证情况”） | `src/server.ts`（`WATCHDOG`）、`public/acde-page/guard.js` |
| 启动时“等上一个 Jellyfin 退出”只认 Jellyfin 程序本身 | 应用每次启动都在新的进程号空间里，上次留下的进程号可能正好是这次后端自己的某个进程；原来的判断只看命令行里有没有 “jellyfin”（安装目录里就有），等 6 秒后把它杀掉，后端被系统重启，页面停在“服务器不可用”。关闭应用后马上重开、而上次的 Jellyfin 来不及删掉进程号文件时会遇到 | `src/server.ts`（`waitForPrevious`） |
| 声明 `fs` 能力，列出 视频、音乐、图片、下载 四个共享文件夹 | 让随包的 Jellyfin 读得到用户的媒体，让新功能能把文件存到用户找得到的地方 | `acde.config.jsonc` |
| 新功能和总管可调用的功能 | 见下面两节 | `src/features.ts`、`public/acde-page/features.js`、`public/acde-page/actions.js` |

## 服务

**随包带的（都由后端作为子进程拉起，随应用一起结束）：**

| 名称 | 版本 | 通信方式 |
| --- | --- | --- |
| Jellyfin 服务端（自包含的 .NET 程序，含网页客户端） | 12.4 | AF_UNIX 套接字 `$ACDE_APP_SOCKETS/jf.sock`（权限 0600），后端只连这个套接字。Jellyfin 另外必开一个 HTTP 端口：只绑 127.0.0.1，端口每次启动在 20000–60000 里随机选一个没人监听的，写进它的 `network.xml`；应用自己不用这个端口 |
| ffmpeg、ffprobe（jellyfin-ffmpeg） | 8.1.3-2 | 不常驻；Jellyfin 扫描媒体时调用，新功能“截图”“导出片段”时由后端调用 |

后端自己的 HTTP 服务在 `$ACDE_APP_SOCKETS/http.sock`，页面经运行时给的 `3000.sock` 进来。数据库是 Jellyfin 自带的 SQLite，在应用数据目录里，不需要另装数据库。

**现场安装的：** 没有。

## 核心功能怎么验

应用自带一部 90 秒的示例影片（*Big Buck Bunny* 片段，640×360，H.264 + AAC 的 MP4，带海报和本地元数据，CC BY 3.0），第一次启动时复制到应用数据目录的 `media/Movies/` 下，所以下面四条在没有任何媒体、也不联网的机器上就能做完。下面的界面文字是系统语言为中文时的；英文界面对应的文字在括号里。

1. **首次向导创建管理员和媒体库**
   1. 打开应用，等“正在启动 Jellyfin 媒体服务器…”消失 → 看到“欢迎来到 Jellyfin！”。点“下一个”(Next)。
   2. “请介绍一下你自己”页：用户名已预填为系统用户名，可改（如 `admin`）；填密码和密码（确认），点“下一个”。
   3. “设置你的媒体库”页：点页面底部的“添加示例片库”(Add the sample library) → 提示“已添加媒体库‘示例电影’”，页面上出现这个媒体库。
      也可以用 Jellyfin 自己的方式：点“添加媒体库”→“内容类型”选“电影”→“文件夹”旁的“+”→ 在“选择路径”里点列表中以 `media/Movies` 结尾的那一行（示例片库；列表最前面还有 视频、音乐、图片、下载 四个文件夹）→“确定”→“确定”。
   4. 连点三次“下一个”（元数据语言、远程访问），最后点“完成”(Finish) → 看到“请登录”。
   5. 填刚才的用户名和密码，点“登录”(Sign In) → 进入首页，“我的媒体”下有刚建的媒体库。
2. **扫描出一部电影并显示信息**
   1. 首页“最近添加的…”下出现 **Big Buck Bunny**（2008）和它的海报（添加媒体库后会自动扫描，几秒钟；没出现时：右上角用户菜单 →“控制台”→“媒体库”→“扫描所有媒体库”）。
   2. 点这部影片 → 详情页显示标题、年份 2008、时长 2m、分级 G、视频“360p H264 SDR”、音频“AAC - Stereo”、简介、导演 Sacha Goedegebure、类型 Animation / Comedy / Short。
3. **直接播放这部电影并拖动进度**
   1. 在详情页点“播放”(Play) → 画面开始播放，窗口标题变成影片名。这是直接播放：页面请求的地址是 `/Videos/<编号>/stream.mp4?Static=true`，不经转码。
   2. 移动鼠标显出底部控制条，拖动进度条（或点进度条上的某处）→ 画面跳到对应位置继续播放，左侧时间随之变化。不用鼠标拖动也可以：暂停时画面左上角（标题下面）有“跳到时间（秒，或 分:秒）”输入框，填 `60` 或 `1:00`，按“跳转”或回车 → 画面跳到 1:00，旁边写出“已跳到 1:00”。
   3. 点左上角的返回箭头 → 停止播放，回到详情页；再点“播放”（此时按钮名为“恢复播放”）会从上次位置继续。
4. **新建用户并限制它能看的媒体库**
   1. 右上角用户菜单 →“控制台”(Dashboard) →“用户”(Users) →“添加用户”(Add User)。
   2. 填名称（如 `guest`）和密码；“允许访问所有媒体库”保持不勾选，在“媒体库”下只勾选要给它看的那个（要验证“看不到”，就一个都不勾）；点“保存”(Save) → 跳到这个用户的资料页。
   3. 用户菜单 →“退出”，用新用户登录 → 首页“我的媒体”里只有勾选过的媒体库（一个都没勾时首页没有媒体库，也搜不到 Big Buck Bunny）。

**数据不丢：** 完全退出应用再打开，直接回到首页（登录状态记在应用的存储里），媒体库、用户、播放进度都在；`设置 → 显示` 里改的语言、主题等也在。这些都存在 `~/.local/share/acde/apps/jellyfin/jellyfin/` 的数据库和配置文件里。

## 新功能

原版 Jellyfin 没有、这个 Dopame 版新加的四个功能。入口都是带文字或名称的原生按钮；每个也可以由总管直接调用（见下一节）。

1. **示例片库与本机文件夹快捷入口**
   用途：新装的机器上没有媒体时，一键就有一个能播的媒体库；选文件夹时不用在整个文件系统里找。
   验证：① 向导的“设置你的媒体库”页底部有“添加示例片库”，点一下即建好（见上面第 1 条）；登录后，右下角圆形的“Dopame 工具”按钮 →“把自带的示例电影添加为媒体库”作用相同，已添加过时提示“示例电影已在媒体库‘…’中”。② 任何选文件夹的地方（如 控制台 → 媒体库 → 添加媒体库 → 文件夹“+”），“选择路径”列表最前面是示例片库和用户的 视频、音乐、图片、下载 文件夹，原版只列出磁盘挂载点。
2. **截图**
   用途：把影片当前这一帧存成图片。
   验证：播放 Big Buck Bunny，在底部控制条上点相机图标的“保存截图”(Save snapshot) → 底部提示“截图已保存：图片/Jellyfin/Big Buck Bunny 00-00-12.png”（时间是当时的播放位置）；到系统的“图片”文件夹里的 `Jellyfin` 子文件夹能看到这张 PNG。不播放时，影片详情页的相机按钮保存第 0 秒的一帧。
3. **导出片段**
   用途：把影片的一段原样（不重新编码）另存成一个视频文件。
   验证：在 Big Buck Bunny 详情页点剪刀图标的“导出片段”(Export clip) → 弹出对话框，开始时间填 `0:10`，结束时间填 `0:25`，点“导出” → 提示“片段已保存：视频/Jellyfin Clips/Big Buck Bunny 00-00-10 to 00-00-25.mp4”；系统“视频”文件夹的 `Jellyfin Clips` 子文件夹里有这个约 15 秒的 MP4。结束时间不晚于开始时间时，对话框里提示“结束时间要晚于开始时间”，不导出。
4. **导出片库清单**
   用途：把片库里所有条目的清单存成表格，方便整理、核对或交给别的工具。
   验证：右下角“Dopame 工具”→“导出片库清单为 CSV（保存到‘下载’）” → 提示“片库清单已保存：下载/jellyfin-library-<日期-时间>.csv（1 项）”；系统“下载”文件夹里有这个文件，第一行是表头（Title、Type、Year、Minutes、Genres、Rating、Played、Resolution、Video、Audio、Container、SizeMB、Path），第二行是 Big Buck Bunny。选“Markdown”则存成 `.md` 表格。

## 总管

**总管能操作** —— 网页客户端本身大部分按钮有文字或 `title`，表单项有 `<label>`。补的是没有的那些（`public/acde-page/names.js`，只加属性，不改外观）：

- 只有图标的按钮：有 `title` 的把它同时写成 `aria-label`；没有的按用途或图标取名，例如媒体库文件夹行上的“移除文件夹”、卡片和列表项上的“更多选项”、对话框的“关闭”、播放条上的“播放或暂停”“快退”“快进”“静音”“字幕”“音轨”“播放设置”。
- 播放器的两个滑块：“播放进度”“音量”。
- 播放器画面：播放时控制条会自动隐藏，所以画面中部放了一个透明的、有名字的按钮（见上表 `player.js`），按它暂停后控制条保持显示，“播放”“返回”等都能按。
- 播放进度：进度条只能拖动或点在某一处，靠元素名字操作的使用者做不了（给滑块设值不会跳转）。所以暂停时左上角（标题下面）多一个“跳到时间（秒，或 分:秒）”输入框和“跳转”按钮，跳转后旁边用文字写出“已跳到 分:秒”。
- 自绘的复选框和单选框：真正的 `<input>` 被隐藏，屏幕上是一个 `<label>`，补上 `role="checkbox"` / `role="radio"` 和 `aria-checked`，状态随点击更新（例如“允许访问所有媒体库”和每个媒体库的勾选项）。
- 新加的界面都用原生元素：`<button>` 带文字或 `aria-label`，对话框是 `role="dialog"` 并带标题，输入框有 `<label>`，出错信息是 `role="alert"`，操作结果的提示是 `role="status"`；启动提示也是 `role="status"`，“加载中 / 失败 / 完成”都写成了文字。

**总管能调用** —— 在 `acde.config.jsonc` 的 `actions` 里声明了 15 个功能，由 `public/acde-page/actions.js` 用 `acde:actions` 登记处理函数；应用没开着时调用，系统会先把它打开；服务端还在启动、网页客户端还在恢复上次登录时，调用会等它们就绪再执行。参数都做了检查，失败返回 `{ error: { code, message } }`。本地用 `acdev action jellyfin <功能名> '<JSON 参数>'` 调试。

| 功能 | 做什么 | 对应 |
| --- | --- | --- |
| `get_status` | 是否已完成首次设置、谁登录着、有哪些媒体库、正在播什么；`next` 字段提示下一步该调哪个 | 入口 |
| `setup_server` | 首次设置：建管理员、加示例片库、完成向导并登录 | 核心 1 |
| `sign_in` | 用用户名和密码在窗口里登录 | 核心 1、4 |
| `list_libraries` | 媒体库列表，以及本机可用来建库的文件夹 | 核心 1 |
| `add_library` | 用某个文件夹建媒体库并开始扫描 | 核心 1 |
| `scan_libraries` | 扫描所有媒体库，等扫描结束，返回影片数和标题 | 核心 2 |
| `list_movies` | 影片列表（可搜索）：编号、标题、年份、时长、简介、类型、是否看过 | 核心 2 |
| `get_movie` | 一部影片的详细信息：简介、人员、文件、容器、视频和音频流 | 核心 2 |
| `play_movie` | 在窗口里播放一部影片（直接播放），可指定跳到第几秒；真正开始播了才返回位置、时长、画面尺寸 | 核心 3 |
| `control_playback` | 对正在播放的影片：查询位置、暂停、继续、跳转、停止 | 核心 3 |
| `list_users` | 用户列表，以及每个用户能看哪些媒体库 | 核心 4 |
| `create_user` | 新建用户；给了 `libraries` 就只能看这些媒体库 | 核心 4 |
| `save_snapshot` | 截图存到 图片/Jellyfin | 新功能 2 |
| `export_clip` | 导出片段到 视频/Jellyfin Clips | 新功能 3 |
| `export_library_list` | 导出片库清单到 下载 | 新功能 4 |

**每个功能的测试数据和预期结果** —— 从刚装好、还没做首次设置的状态开始，按表里的顺序调用（`acdev action jellyfin <功能> '<参数>'`，或者把“可以这样对总管说”一栏的话交给总管）。示例影片是随包的 Big Buck Bunny（90 秒）。

| 功能 | 核心任务 | 测试数据（参数） | 可以这样对总管说 | 预期结果 |
| --- | --- | --- | --- | --- |
| `get_status` | 入口 | `{}` | 看看 Jellyfin 现在是什么状态 | 首次设置前：`setupCompleted: false`，`next` 提示调用 `setup_server`；设置后：`signedIn: true`、`user: "admin"`、`libraries` 里有“示例电影” |
| `setup_server` | 1 | `username` 填 admin，`password` 填自己定的管理员密码，`addSampleLibrary` 填 true | 帮我完成 Jellyfin 的首次设置，管理员叫 admin，密码用（你定的密码），加上示例片库 | `ok: true`，窗口进入首页并已登录；随后 `get_status` 显示 `setupCompleted: true`、`user: "admin"`、媒体库“示例电影” |
| `sign_in` | 1、4 | `username` 填 admin，`password` 填上一步定的密码 | 用 admin 登录 Jellyfin | 返回 `user: "admin"`、`isAdministrator: true`，窗口显示该用户的首页；密码错时返回 `error.code: "sign_in_failed"` |
| `list_libraries` | 1 | `{}` | 有哪些媒体库 | 列出“示例电影”（类型 movies、文件夹路径），以及本机可用来建库的文件夹 `folders`（`place` 为 sample、sample-movies、videos、music、pictures、downloads） |
| `add_library` | 1 | `{"name":"我的视频","kind":"movies","place":"videos"}` | 用“视频”文件夹建一个叫“我的视频”的电影库 | 返回新库的名字和文件夹；`list_libraries` 里多出“我的视频” |
| `scan_libraries` | 2 | `{}` | 扫描一下媒体库，告诉我有哪些影片 | 等扫描结束后返回 `videos: 1` 和标题 `["Big Buck Bunny"]` |
| `list_movies` | 2 | `{"query":"bunny"}` | 片库里有什么电影 | `count: 1`，一条：标题 Big Buck Bunny、年份 2008、`durationSeconds: 90`、类型 Animation / Comedy / Short、简介 |
| `get_movie` | 2 | `{"title":"Big Buck Bunny"}` | Big Buck Bunny 的详细信息 | 文件路径、`container: "mp4"`、`durationSeconds: 90`、视频流 h264 640×360、音频流 aac、`rating: "G"`、导演 Sacha Goedegebure、工作室 Blender Foundation |
| `play_movie` | 3 | `{"title":"Big Buck Bunny","positionSeconds":30}` | 从第 30 秒开始播放 Big Buck Bunny | 窗口进入播放器并出画面；返回 `playing: true`、`positionSeconds` 约 30～31、`durationSeconds: 90`、`width: 640`、`height: 360` |
| `control_playback` | 3 | 依次 `{"command":"seek","positionSeconds":70}`、`{"command":"pause"}`、`{"command":"status"}`、`{"command":"stop"}` | 跳到 1 分 10 秒，然后暂停，告诉我停在哪 | seek 后 `positionSeconds` 约 70～71；pause 后 `paused: true`；stop 后窗口回到详情页，返回 `playing: false`。没在播放时，status 返回 `playing: false`，其余命令返回 `error.code: "not_playing"` |
| `list_users` | 4 | `{}` | 有哪些用户，各自能看什么 | 列出 admin（`libraries: "all"`）和已建的其他用户 |
| `create_user` | 4 | `username` 填 kid，`password` 填给这个用户定的密码，`libraries` 填 `[]` | 新建用户 kid，密码用（你定的密码），不让他看任何媒体库 | `ok: true`；`list_users` 里多出 kid，`libraries: []`；之后 `sign_in` 成 kid，`list_movies` 返回 `count: 0`，首页没有媒体库 |
| `save_snapshot` | 新功能 2 | `{"title":"Big Buck Bunny","positionSeconds":20}` | 把 Big Buck Bunny 第 20 秒的画面存成图片 | 返回文件路径和大小；“图片/Jellyfin”里多一张 `Big Buck Bunny 00-00-20.png` |
| `export_clip` | 新功能 3 | `{"title":"Big Buck Bunny","startSeconds":10,"endSeconds":20}` | 把 Big Buck Bunny 的 10 到 20 秒导出成一个片段 | 返回文件路径、大小和起止秒数；“视频/Jellyfin Clips”里多一个 `Big Buck Bunny 00-00-10 to 00-00-20.mp4`（重名时加编号） |
| `export_library_list` | 新功能 4 | `{"format":"csv"}` | 把片库清单导出成 CSV | 返回文件路径和 `items: 1`；“下载”里多一个 `jellyfin-library-<日期时间>.csv` |

`setup_server`、`sign_in`、`add_library`、`scan_libraries`、`play_movie`、`control_playback`、`create_user`、`save_snapshot`、`export_clip`、`export_library_list` 标为 `risky`（会改动数据或窗口状态），其余标为只读；没有会删除数据的功能。

**验证情况（dopameos-20261209-1，全新镜像）** —— 最后一轮在刚启动、没装过任何应用的 `dopameos-20261209-1-x86_64.qcow2` 上做：

- 安装：登录 tester 后照上面“安装”一节的三条命令做（`git clone`、`bun install`、`acdev install`），没有别的步骤，约 3 分钟装完，“应用”里出现 Jellyfin。我们所在的网络连不上 GitHub，所以这三条命令是带着 `https_proxy` 环境变量跑的，除此之外没有改动。
- 打开：从“应用”里点 Jellyfin，15 秒进到设置向导。
- 上表的功能按顺序调用：首次设置、扫描、列出和查看影片、从第 30 秒播放（出画面 640×360）、跳到 70 秒、暂停、停止、新建不能看任何媒体库的用户并用它登录（影片数为 0，首页显示“这里没有可显示的内容”）、截图、导出片段、导出清单、用“视频”文件夹再建一个库，结果都与表中一致；暂停时总管能读到“画面”按钮、“跳到时间”输入框、“播放进度”滑块和各个按钮。
- 数据不丢：完全关闭应用再打开，仍是登录状态，两个媒体库、两个用户、影片信息都在。
- 内存：应用运行中占用到过 1.25 GB，上限是 4 GiB（`heapMb` 那一行）。
- 启动：连续关闭、打开 30 次，30 次都进到了首页；其中第 14 次首页点名的脚本有 22 个没有送到，看门狗重新请求后页面正常进入首页（从打开到进首页 16 秒）。
- 大文件：107 MB 的影片从头播放、从 900 秒播放、跳到 25:00、恢复播放都正常，与 90 秒的样片来回切换 7 次每次都播对。
- 总管（配了 OpenAI 兼容的模型服务，deepseek-v4-flash）在这个镜像上做了四件事：问片库里有哪些电影，它自己看界面、点媒体库回答；要求用应用的功能从第 30 秒播放再暂停，它调了 `get_status`、`list_movies`、`play_movie`、`control_playback`，答暂停在第 48 秒（实际 47.97 秒），其中第一次把 `control_playback` 的参数名写成了 `action` 被拒，查了说明后调对（此后 `action` 已作为 `command` 的别名加进声明）；要求只看界面把进度调到 1 分钟，它打开应用、进详情页、播放、暂停、在“跳到时间”里填 1:00 按回车，播放器停在 1:00；“跳到时间”挪到左上角后再要求它调到 0:45 并点“跳转”按钮，播放器停在 0:45。当时“跳到时间”在右上角，窗口右边超出了 1280 宽的屏幕，它点“跳转”按钮三次都点在屏幕外，所以挪到了左边。

**验证情况（dopameos-20261205）** —— 较早的各轮在这个镜像的虚拟机上做：
- 15 个功能都用 `acdev action jellyfin <功能名> … --session vm` 各调过至少一次（`setup_server` 是在清空应用数据后调的），包括参数错误、片名不存在、未在播放等出错情况。
- 给系统自带的“Dopa 总管”配了一个 OpenAI 兼容的模型服务（deepseek-v4-flash），用自然语言让它做了三件事，它自己选功能并调通：首次设置并报告扫描结果（`get_status` → `setup_server` → `scan_libraries` → `list_movies`）、从第 30 秒播放并暂停（`play_movie` → `control_playback`）、新建不能看任何媒体库的用户（`create_user` → `list_users`）。
- 大文件：用样片重复拼接出 54、64、75、91、107、537 MB 的 MP4 放进示例片库。分段直放加上之前，91 MB 以上的播不出来并让应用窗口消失；加上之后，107 MB（30 分钟）和 537 MB（2.5 小时）的都用 `play_movie`、`control_playback` 验证过：从头播放、从指定位置播放、跳到另一段（如 25:00）、再跳回来，时间轴显示整部片长；107 MB 的那部在 14:00 附近一段播完后自动接上了下一段。537 MB 的那部还用“跳到时间”输入框跳到了 1:00:00（跳转后会接着播放，不停在暂停）。用虚拟机的鼠标在 107 MB 的那部上点进度条 25% 处（跳到 7:28）、按住从 20% 拖到 55% 处松手（跳到 16:37）都有效；在 90 秒的样片上同样点、拖也有效。
- 启动：加上看门狗之后连续关闭、打开 45 次，45 次都进到了首页，看门狗一次也没有动作。这 45 次里没有出现卡在空白窗口的情况，所以它“重新请求缺的脚本”这一步没有在真正卡住的现场得到验证。
- 上表的调用顺序在把应用数据移走后的全新状态下重新走过：`get_status` 返回 `setupCompleted: false` 和下一步提示，`setup_server` 成功并进入首页，随后 `get_status`、`scan_libraries`、`list_movies` 的结果与表中一致。`play_movie` 在两部影片之间来回切换 8 次（带和不带起始位置），每次播的都是指定的那一部。
- 要求总管不用功能、只看界面点击时，它用“画面”按钮继续播放、再暂停，再按“返回”回到了详情页。又要求它只看界面把播放进度调到 1 分钟：它先给“播放进度”滑块设值（无效），随后在“跳到时间”里填 60 并回车，播放器停在 1:00。总管自己打开应用时（窗口在用户的桌面上），它只靠点击从首页进了电影列表，再进了 Big Buck Bunny 的详情页，读出了年份和分级。应用是被一次功能调用启动的时候，系统把窗口开在“Agent 桌面”上，总管对这个窗口的点击不生效；用 `acdev new` 生成的空白模板应用加一个计数按钮做对照，结果相同（点 4 次，计数仍是 0），所以这是系统对这类窗口的处理，不是本应用的问题。总管对窗口按一次键之后，窗口回到用户桌面，点击恢复正常。
- 总管偶尔会先猜错参数名（例如把 `username` 写成 `userName`），被系统按参数模式拒绝后，它查看功能说明再调成功。

## 已知问题和限制

- **启动偶尔停在空白窗口**（上面“改了什么”里有次数）。遇到时关闭窗口重新打开即可，数据不受影响。
- **启动要等约 10 秒**（Jellyfin 是个不小的 .NET 程序），第一次更久；期间窗口显示启动提示和已等待的秒数。
- **大的视频文件是分段播放的。** 超过 70 MB 的视频每段约 48 MB（时长随码率而定，码率 8 Mbps 的影片每段约 48 秒，1 Mbps 的约 6 分钟）。一段播完接下一段时会停顿一两秒；拖动进度不是立刻跳，而是重新取一段，也要一两秒；每段从最近的关键帧开始，所以落点可能比指定的位置早几秒。暂停时用“跳到时间”跳转后，影片会接着播放。超过 80 MB 的**音频**文件没有做分段，没有测过，按同样的原因估计播不了。
- **只能播放 Dopame OS 能直接解码的文件。** 页面没有 MediaSource，所以 Jellyfin 的 HLS 转码播放用不了；已验证能播的是 MP4（H.264 + AAC）。系统的 GStreamer 插件里还有 Matroska / WebM、VP8 / VP9、AV1、H.265、MP3、Opus、Vorbis、FLAC 的解封装和解码，这些格式应当也能直接播，但没有逐一验证。需要转码才能播的文件会报“播放错误”。
- **全屏**：页面没有 Fullscreen API，播放器的“全屏”按钮改成了让整个应用窗口全屏（再按一次、按 Esc 或离开播放器退出）。窗口全屏时，用 `acdev act` 按元素发的点击会偏下约一个标题栏的高度而点不中（鼠标点击正常），总管在全屏时点击可能同样不准，没有验证。
- **媒体库只能指到应用看得到的文件夹**：示例片库，以及用户的 视频、音乐、图片、下载。别处的文件夹在“选择路径”里看不到或是空的。
- **联网才有的功能需要联网**：从 TMDb 等抓取元数据和海报、插件目录、字幕下载。示例影片的信息来自随包的 `.nfo`，不联网也有。
- **远程访问、局域网发现、DLNA、投放到设备** 不可用：服务端只听应用自己的套接字和 127.0.0.1。
- **硬件解码 / 硬件转码** 没有配置。
- **控制台里“重启”“关机”服务器**：重启可以用；关机后 Jellyfin 会在几秒内被后端重新拉起（期间页面的请求会等待），相当于重启。要停掉它，关闭应用窗口即可。
- 在 `acdev dev` 的开发容器（没有 GStreamer 插件扫描器的环境）里视频可能不出画面；在 Dopame OS 上正常。
- 应用占磁盘约 490 MB（Jellyfin 235 MB、ffmpeg 与 ffprobe 210 MB、库 37 MB）。

排查问题：在应用数据目录里建一个名为 `debug` 的空文件（`touch ~/.local/share/acde/apps/jellyfin/debug`）再打开应用，后端会把每个请求和启动失败时的环境信息写进系统日志（`journalctl --user -f | grep jellyfin-app`）；Jellyfin 自己的日志在 `~/.local/share/acde/apps/jellyfin/jellyfin/log/`。

## 仓库结构

```
upstream/jellyfin, upstream/jellyfin-web   原项目，git 子模块，固定在 v12.4
patches/            说明：没有源码补丁，改动在哪
acde.config.jsonc   应用配置：入口、后端、backend.files、fs 能力、actions
scripts/fetch.ts    按固定版本和校验值下载随包的程序和库，改写加载器路径
src/                后端适配层：server.ts（拉起 Jellyfin、提供页面、转发）、fonts.ts、features.ts、extra.ts
public/acde-page/   注入页面的脚本和样式：启动提示、刷新拦截、字体、控件名称、播放器、新功能、总管功能
sample-media/       示例影片（CC BY 3.0，见其中的 README.md）
```

## AI 工具

- 使用了 AI 编程助手，辅助阅读 Dopame / acdev 文档和 Jellyfin 源码、编写适配层代码与本文档，以及在开发容器和 Dopame OS 虚拟机里调试、验证。
