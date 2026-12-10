# 从源码构建

普通安装使用 Release 中的两个 `.tgz`。开发时，宿主和设置页使用 DeepSeek Harness 源码中的 TypeScript 配置、Typert 生成器、客户端打包器和测试运行器。

## 准备工作区

以下命令从本插件仓库根目录执行，使用 Node.js 24、上游指定的 pnpm 11.28.5 和 Python 3.9+。编译基线为 DSH 源码提交 `d743267388641bc76f17c45ce8b4c231aed1d32c`，桌面安装验证版本为 `0.2.3-alpha.2`。 [上游源码](https://github.com/deepseek-ai/deepseek-harness/tree/d743267388641bc76f17c45ce8b4c231aed1d32c)

```sh
PLUGIN_DIR="$PWD"
git clone https://github.com/deepseek-ai/deepseek-harness.git ../dsh-memory-build
cd ../dsh-memory-build
git switch --detach d743267388641bc76f17c45ce8b4c231aed1d32c
cp -R "$PLUGIN_DIR/packages/host/memory" packages/host/
cp -R "$PLUGIN_DIR/packages/client/ui-settings-memory" packages/client/
git apply "$PLUGIN_DIR/scripts/dsh-workspace.patch"
pnpm install --no-frozen-lockfile
pnpm run build
```

补丁将宿主的源码和类型别名加入上游 TypeScript 工程，让 Typert 能发现记忆服务，并为本地向量依赖声明构建设置。

## 构建两个插件

先生成宿主的类型与 Remote，再构建使用这些类型的设置页。以下命令仍在 DSH 源码根目录执行。

```sh
pnpm exec tsc -p packages/host/memory/tsconfig.json
(cd packages/host/memory && pnpm exec tsdown --config-loader native)
pnpm exec tsc -p packages/client/ui-settings-memory/tsconfig.host.json
pnpm exec tsc -p packages/client/ui-settings-memory/tsconfig.client.json
(cd packages/client/ui-settings-memory && pnpm exec tsdown --config-loader native)
python3 "$PLUGIN_DIR/scripts/pack.py" --workspace "$PWD" --out "$PLUGIN_DIR/dist"
```

源码包使用上游的 `workspace:` 依赖。打包脚本核对源码，并将其替换为[发行包的依赖版本范围](../scripts/release-peers.json)，写出两个带许可证的安装包和 `SHA256SUMS`。宿主提供 `memory` 服务。设置页通过自带的 `memoryLayers` Remote 调用同一个宿主，原装 DSH 安装这两个包即可访问记忆管理和 Dreaming。

## 测试

```sh
pnpm exec vitest run packages/host/memory/tests packages/client/ui-settings-memory/tests
```

SDK 组合测试使用临时目录和回环地址上的模拟模型，覆盖提取、持久化及证据回读。本地向量回归需要已缓存的 `Xenova/paraphrase-multilingual-MiniLM-L12-v2` 模型。把 `DSH_MEM0_TEST_MODEL_CACHE` 指向包含 `Xenova/` 的目录再运行同一命令，可覆盖中文同义检索、工作区隔离和重启后重建索引。
