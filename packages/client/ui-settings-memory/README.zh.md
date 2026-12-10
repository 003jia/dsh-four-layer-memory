---
description: "查看本地记忆并管理 Mem0 语义召回。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-settings-memory

[English](README.md) | 中文

## 概述

本包通过 Host Remote 编辑记忆偏好与已保存事实。

## 详细说明

注册记忆设置分区，展示独立的总开关、自动提取和 Mem0 开关。页面报告真实的 Mem0 索引就绪状态和数量；准备索引不会调用提取。索引失败时明确提示使用关键词召回。已保存记忆按项目分组，显示自动提炼的标题、摘要、来源、作用域和更新时间；长内容可在原地展开。手动总结使用已加载对话。草稿打开时冻结其他条目操作，避免覆盖未保存输入。编辑和删除失败后保留输入；确认退出恢复键盘焦点，目标记忆已消失时给出提示。分层证据按钮标明所属记忆；Dreaming 只对当前可选作用域执行。

Host 负责持久化、作用域和手写条目保护。关闭 Memory 或 Mem0 都保留事实；关闭 Mem0 使用 Host 的词面召回。

## 模型体验

Indirectly, through the [Memory Host](https://github.com/003jia/dsh-four-layer-memory/tree/main/packages/host/memory)，由它拥有提取请求和追加的召回。页面收集用户意图并呈现快照。

#### KV Cache effect

呈现页面不增加模型输入。偏好和事实编辑可能影响 Host 后续召回。

## 已知限制与暂缓事项

- **手动提取需要已加载对话**：页面不会自行打开归档会话。
- **就绪状态需明确刷新**：后台提取后使用刷新读取最新索引状态。
- **记忆准确性由用户负责**：页面不会验证模型的解释。

## 开发备注

运行入口及组合元数据位于本包的 `src/` 和 `package.json`。
