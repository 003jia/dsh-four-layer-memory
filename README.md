# DSH 四层记忆

给 DeepSeek Harness 桌面版加上跨会话记忆。你在一个项目里说“这个仓库统一用 pnpm”，下次打开同一项目问“怎么装依赖”，助手就可以取回这条约定。想核对当初为什么这样定，可以从设置页找到当时的用户原话。

## 四层分别记什么

| 层 | 保存或组织的内容 | 以 pnpm 这条项目约定为例 |
| --- | --- | --- |
| **L0 原始证据** | 引用 DSH 原生会话中的工作区、会话和事件序号，可按需回读来源。 | 定位到你提出约定的那条消息。 |
| **L1 规则与事实** | 保存可复用的项目规则或明确偏好，记录作用域、收录时间、修订和已有证据。 | “本项目统一用 pnpm，避免混用锁文件。” |
| **L2 场景** | 按工作区和领域组织 L1 条目。当前问题命中场景时，列出相关规则的引用。 | 问安装或构建问题时，在“开发与排错”场景找到这条约定。 |
| **L3 已确认指针** | 为常用场景保存简短入口，召回时只占用一小段上下文。 | 场景反复用到后，Dreaming 提议晋升。确认后出现指向“开发与排错”的带日期索引。 |

```mermaid
flowchart LR
    L0["L0 · 原始证据"] -->|提取可复用信息| L1["L1 · 规则与事实"]
    L1 -->|按工作区和领域分组| L2["L2 · 场景"]
    L2 -->|Dreaming 提议，用户确认| L3["L3 · 场景指针"]
    L1 -->|命中的规则| Q["同一项目的新对话"]
    L2 -->|相关场景| Q
    L3 -->|简短索引| Q
```

默认一次最多取 **5 条规则、2 个场景**。已确认指针合计最多 **500 字符**，计入整个记忆块的 **6,000 字符**预算。想了解证据失效后如何回查、什么会增加场景热度，以及如何撤销一次整理，可阅读[四层架构详解](docs/architecture.md)。

## 安装

本次发行对应 **DeepSeek Harness 桌面版 0.2.3-alpha.2**，包含记忆宿主和设置页。先启动桌面应用一次以初始化配置，再完全退出。从同一版 Release 下载 `dsh-memory-host.tgz`、`dsh-memory-settings.tgz` 和 `SHA256SUMS`，放在一个可长期保留的目录，进入该目录执行。 [下载插件](https://github.com/003jia/dsh-four-layer-memory/releases/latest)

```sh
shasum -a 256 -c SHA256SUMS
dsh plugin --profile desktop add \
  "file:$PWD/dsh-memory-host.tgz" "file:$PWD/dsh-memory-settings.tgz" \
  --config.auto-install-peers=false \
  --allow-build=better-sqlite3 --allow-build=onnxruntime-node \
  '--allow-build=!sharp' '--allow-build=!protobufjs'
```

以上为 macOS 命令。若终端找不到 `dsh`，可用 `"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"` 替换命令开头的 `dsh`。首次安装时，以上选项允许运行 SQLite 和 ONNX 的安装脚本，并跳过另外两项的脚本。已有这些依赖构建设置的 profile 可沿用原有选择。首次准备本地向量索引需要下载嵌入模型。自动总结会把本次选中的对话片段交给该会话配置的模型。

重新打开 DSH，进入 **设置 → 记忆**，打开记忆开关。可以先手动添加一条项目约定，再在同一工作区新开对话提问。在 **分层记忆与 Dreaming** 里可以查看场景、回读有依据的条目、预览和应用整理建议。

## 源码

| 组件 | 入口 |
| --- | --- |
| 记忆宿主 | [提取与会话接入](packages/host/memory/src/index.ts) · [分层召回](packages/host/memory/src/layered.ts) · [Dreaming](packages/host/memory/src/dreaming.ts) |
| 记忆设置页 | [条目管理](packages/client/ui-settings-memory/src/client/MemorySettings.tsx) · [分层与整理面板](packages/client/ui-settings-memory/src/client/MemoryLayersPanel.tsx) |
| 测试和构建 | [宿主测试](packages/host/memory/tests) · [设置页测试](packages/client/ui-settings-memory/tests) · [开发说明](docs/development.md) |

这是适配 DeepSeek Harness 的社区插件。代码采用 [MIT 许可证](LICENSE)，打包的第三方组件另附其许可声明。
