# 记忆与知识库融合

打开 DSH 的「设置 → 记忆 → 启用 Memory」，再打开「四层记忆与知识库融合」。设置页显示 L4 常驻条数、三个检索档位的专题数，以及实际生成的日记、周报和月报数量。首次启用会建立三个产品规则专题，并从此时起记录新对话。

## 一条问题怎样找到原文

假设 Obsidian 里有一份注明日期的 `制度/样例配额.md`。可以对 DSH 说「请读这份文件，把配额登记为知识库专题」。助手用 `memory_register_topic` 写入一个 P1 专题，并登记标题、用途、触发词、来源日期、档位和原文链接。来源可以是现有的 Markdown、文本或 PDF。

下次问「当前配额是多少」，助手先用 `memory_lookup` 查索引，再用返回的专题路径读到 Obsidian 仓库内的来源路径。对于文本，把 `sourceReads` 中的入口传给同一工具，就能读取当前文件和 SHA-256。安装了 Obsidian Knowledge MCP 时，可用 `knowledge_read` 回读原文，再用 `knowledge_citations` 核对原句、行号或 PDF 页码。回答应标明来源日期。

| 层 | 存储 | 预算与读取 |
| --- | --- | --- |
| L4 常驻记忆 | 人格、用户画像、长期规则 | 同时满足每轮都需要、长期稳定、有明确用途，并经人工确认。合计最多 10 条。每轮新增的 L4 文本、检索说明和 P0 提醒共计最多 1,000 个 Unicode 字符。 |
| L3 分档知识库 | Obsidian 的索引、专题和原文入口 | P0 相关即读，P1 命中关键词可读，P2 需要明确询问。查索引只返回用途和路径，专题与原文要分别读取。索引和单篇专题各限 8 KiB。 |
| L2 周报和月报 | 带日期的决策、进展、变化、未闭环问题 | 查背景时先月报、再周报，均可按日期点回日记。周报限 2 KiB，月报限 3 KiB。 |
| L1 日记与原文 | 各工作区的日记和分会话原文 | 日记分关键决策、工作进展、待办、新发现、未闭环。摘录指向会话和事件序号。 |

日记和周期摘要用规则摘录原话，无需调用模型。普通陈述默认归入工作进展。归档包括用户文本、助手可见回复、工具调用和文本结果。二进制附件、内部推理和注入上下文由原生 DSH 会话管理。识别到凭据的文本只保存略去标记。

## 目录与调度

```text
$DSH_HOME/four-layer-memory/
  persona.md  user_profile.md  MEMORY.md
  workspaces/<工作区标识>/memory/
    YYYY-MM-DD.md
    conversations/YYYY-MM-DD.md
    conversations/YYYY-MM-DD/<会话标识>.md
    weekly/YYYY-Www.md
    monthly/YYYY-MM.md
  audits/YYYY-MM.md
<Obsidian 仓库>/DSH/FourLayerMemory/knowledge/
  INDEX.md
  topics/*.md
  topics/archive-YYYY-MM.md
```

L3 跟随 DSH 知识库共享配置 `obsidian-knowledge-config.json`。尚未配置 Obsidian 时，使用 `$DSH_HOME/four-layer-memory/knowledge/`。切换知识库后，原专题留在原仓库。同一个 DSH home 共享 L4 和所选知识库。L1、L2 按工作区隔离。私有 SQLite 文件用于记录事件、任务进度和实读计数。

宿主启动及运行期间每分钟检查一次，使用记忆设置的时区。23:00 生成日记，23:30 生成分会话原文。周日 22:00 生成周报，每月 1 日 09:00 汇总上月，10:00 生成上月审计。休眠或 DSH 退出期间错过的任务，下次运行会从已记录事件补齐。晚到事件会刷新对应摘要。没有对话的日期不生成空日记。

## 人工确认与月度审计

本地维护入口随宿主安装包分发。下面的命令使用 Node.js 24，在下载目录另建子目录解包。默认读取与桌面相同的 DSH home。

```sh
mkdir -p memory-admin
tar -xzf dsh-memory-host.tgz -C memory-admin
node memory-admin/package/lib/fusion-admin.js status
node memory-admin/package/lib/fusion-admin.js pin --shelf profile \
  --text '默认用中文回答' --purpose '日常交流' --every-turn --stable --confirm
node memory-admin/package/lib/fusion-admin.js miss --id memory-review
node memory-admin/package/lib/fusion-admin.js audit --month 2026-11
```

新专题默认 P1。月内发生一次实际漏读，审计建议升一档；连续两个完整月零实读，建议降一档。审计列出各专题的实读、漏读、缺失或未登记文件，统计已生成摘要，并从月报抽查最多三条结论到日记和会话事件。L4 的占用目标是 35% 以内。用 `audit --month YYYY-MM --apply --confirm` 确认已结束月份的调档。

清理 L4 时，`archive --shelf … --text '完整的带日期条目' --confirm` 将原条目、日期和来源文件写入当月归档，回读成功并登记索引后，再更新常驻文件。归档到 Obsidian 会把该条原文写入所选仓库。`--help` 可查看所有命令。

原有 L0–L3、Mem0 和 Dreaming 数据仍在原记忆域内。关闭融合开关即可返回原有设置和条目。
