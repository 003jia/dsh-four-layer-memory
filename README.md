# DSH 四层记忆与知识库

给 DeepSeek Harness 接上已有的 Obsidian 知识库。问「这个项目的配额是多少」时，助手先查分档索引，打开对应专题，再从当前原文核对数字和日期。日常对话、周期摘要、专题和每轮必需的少量规则各有自己的位置。

| 四层架构 | 存什么 | 何时读 |
| --- | --- | --- |
| **L4 常驻记忆** | 人格、用户画像、人工确认的长期规则 | 每轮加载。最多 10 条，含检索提醒的新增上下文不超过 1,000 字符。 |
| **L3 分档知识库** | Obsidian 专题索引和有日期的原文入口 | **P0** 话题相关即读，**P1** 命中关键词才读，**P2** 明确问到才读。 |
| **L2 周报与月报** | 工作区的决策、进展、变化和未闭环问题 | 查背景先读月报，再读周报，按日期点回日记。 |
| **L1 日记与原文** | 每日五段日记、分会话的对话及工具文本 | 核实细节时回到当日会话和事件。 |

```mermaid
flowchart BT
    A["L1 · 日记和会话原文"] -->|按日期汇总| B["L2 · 周报和月报"]
    B -.->|人工提炼专题| C["L3 · Obsidian 索引与专题"]
    C -.->|确认稳定且每轮必需| D["L4 · 常驻记忆"]
    Q["新问题"] --> D
    Q -->|查 P0 / P1 / P2| C
    C -->|核对引用| E["知识库当前原文"]
```

在 **设置 → 记忆** 打开总开关和融合开关。想把已有文件接进来，可以对 DSH 说「请把这份配额说明登记成知识库专题」，再在新对话询问配额。读写流程、目录、调度和审计命令见[融合架构](docs/fusion.md)。原有的规则、场景和 Dreaming 模式也可继续使用。[原有模式说明](docs/architecture.md)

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

重新打开 DSH，进入 **设置 → 记忆**。启用融合后可查看 L4 常驻量、P0/P1/P2 专题数，以及已生成的周月报和日记。已有 DSH 知识库配置时，L3 会使用同一 Obsidian 仓库。

## 源码

| 组件 | 入口 |
| --- | --- |
| 融合模式 | [分档知识库](packages/host/memory/src/fusion-knowledge.ts) · [日记与周期摘要](packages/host/memory/src/fusion-journal.ts) · [常驻记忆与审计](packages/host/memory/src/fusion.ts) |
| 记忆宿主 | [提取与会话接入](packages/host/memory/src/index.ts) · [分层召回](packages/host/memory/src/layered.ts) · [Dreaming](packages/host/memory/src/dreaming.ts) |
| 记忆设置页 | [条目管理](packages/client/ui-settings-memory/src/client/MemorySettings.tsx) · [分层与整理面板](packages/client/ui-settings-memory/src/client/MemoryLayersPanel.tsx) |
| 测试和构建 | [宿主测试](packages/host/memory/tests) · [设置页测试](packages/client/ui-settings-memory/tests) · [开发说明](docs/development.md) |

这是适配 DeepSeek Harness 的社区插件。代码采用 [MIT 许可证](LICENSE)，打包的第三方组件另附其许可声明。
