# 云快充桩模拟器

基于《充电桩与云快充服务平台交互协议 V1.6》开发的 Windows 桌面端充电桩模拟器，用于云快充平台的协议联调、充电流程验证、异常场景复现和报文分析。

项目可在一台电脑上运行多个交直流模拟桩，并通过 TCP 连接运营平台。每个模拟桩可配置多把充电枪，各枪独立维护现场状态、充电流程、计量计费和交易记录。

> [!IMPORTANT]
> 本项目采用 **Vibe Coding** 方式开发，规划、实现和验证过程中使用了生成式 AI。项目仍需由使用者结合目标平台、协议版本和真实业务场景进行审查与测试，不应将 AI 生成内容直接视为生产环境正确性的保证。

## AI 模型使用说明

本项目的 AI 协作分工如下：

| 工作内容 | 使用模型 |
| --- | --- |
| 规划文档与实施文档 | GPT-5.6-sol |
| 代码实现 | 约 60% GPT-5.6-sol、约 40% GPT-5.5 |

代码占比为根据开发过程整理的近似值，用于披露 AI 参与情况，不代表按代码行数进行的精确统计。项目中的设计决策、生成代码和测试结果仍需人工复核。

## 核心功能

- 模拟约 10 个交直流充电桩同时在线。
- 支持单桩多枪，各枪独立运行充电流程。
- 支持登录、心跳、计费模型校验和断线重连。
- 支持平台远程启动、在线刷卡启动和 VIN 启动。
- 支持直流 BMS 流程、实时数据上报、停止充电和交易记录上传。
- 支持尖、峰、平、谷分时计费及计费模型快照。
- 支持自动场景、手动推进、异常注入和故障恢复。
- 支持协议帧解析、HEX 查看、日志筛选和数据导出。
- 支持配置、场景、订单、待确认账单和运行日志持久化。
- 支持 Windows 安装包和便携版构建。

详细的协议范围、状态机和验收标准参见 [项目设计文档](docs/superpowers/specs/2026-07-14-ykc-charger-simulator-design.md)。

## 技术栈

- Electron 43
- Vue 3
- TypeScript 5
- Element Plus
- Pinia
- electron-vite
- Vitest
- Playwright
- electron-builder

## 环境要求

- Windows 10 22H2 x64 或 Windows 11 x64
- Node.js `>= 22.12.0 < 23`
- pnpm `10.33.2`

建议通过 Corepack 启用项目声明的 pnpm 版本：

```powershell
corepack enable
corepack prepare pnpm@10.33.2 --activate
```

## 安装与运行

安装依赖：

```powershell
pnpm install
```

启动开发环境：

```powershell
pnpm dev
```

首次使用时，在“平台设置”中填写目标平台的主机与端口，然后创建或导入模拟桩配置。桩号必须为 14 位十进制数字，并应与目标平台中的设备资料保持一致。

## 检查与测试

```powershell
# 校验 TypeScript 类型
pnpm typecheck

# 运行代码检查
pnpm lint

# 运行单元测试和集成测试
pnpm test

# 运行桌面端端到端测试
pnpm test:e2e

# 校验协议参考文件并构建应用
pnpm build
```

协议校验命令会检查仓库内参考 PDF 的 SHA-256，避免在协议基准文件发生变化后继续静默构建。

## Windows 打包

生成 NSIS 安装包和 portable 便携版：

```powershell
pnpm dist:win
```

打包前会先执行协议参考文件校验和应用构建。

## 项目结构

```text
src/
  core/       协议编解码、领域状态机和计量计费
  main/       Electron 主进程、TCP 连接、运行时与持久化
  preload/    受控 IPC 接口
  renderer/   Vue 桌面界面
tests/
  unit/       单元测试
  integration/集成测试与假平台联调
  renderer/   渲染层组件测试
  e2e/        Electron 端到端与视觉回归测试
docs/
  reference/  云快充协议参考文件
  superpowers/设计文档与实施文档
```

## 协议说明

项目实现以仓库中的《充电桩与云快充服务平台交互协议 V1.6》为协议基准。不同运营平台可能存在私有扩展、字段解释差异或兼容性要求，接入前应根据目标平台的实际报文进行核对。

本项目是协议联调和功能测试工具，不模拟真实充电硬件、电气安全机制或真实 BMS，也不应用于充电安全认证、计量认证或生产设备控制。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。你可以使用、复制、修改、合并、发布、分发、再许可及销售本软件的副本，但必须保留原始版权声明和许可声明。

Copyright (c) 2026 gitee1
