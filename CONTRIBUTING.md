# 参与贡献

感谢你愿意改进 AShareOS。提交之前请先读完这一页。

## 项目的边界

这些是项目的硬性约束，不符合的改动不会被合并：

- **不构成投资建议。** 任何界面文字和文档都不得暗示收益、推荐买卖或夸大预测能力。预测页和 README 中的风险提示必须保留。
- **不做交易。** 不接入券商、下单、账户或任何资金相关的功能。
- **只用规则，不用黑箱。** 预测必须是确定性的、可解释的规则；每条规则都要能在界面上说明“为什么触发”。
- **尊重数据源。** 不伪造浏览器标识、Referer 或 Cookie，不绕过验证和限流，不提高默认请求频率。新增数据源时必须在 README 的“数据来源与使用条款”中写明其条款和限制；条款不明或不允许的，要么不加，要么默认关闭。
- **本地优先。** 不加入遥测、账号或云端同步。

## 开发流程

```bash
npm install
npm run dev
```

提交 Pull Request 前请在本地跑通：

```bash
npm run lint
npm run typecheck
npm test
npm run test:e2e
```

## 代码约定

- TypeScript 严格模式，不使用 `any`。
- `src/shared` 里的代码必须是纯函数、不依赖 Electron 或 DOM，并有单元测试。指标必须是因果的（第 i 个值只依赖第 i 个及之前的输入）。
- 修改或新增指标、规则、回测逻辑时，必须同时更新：单元测试、`zh-CN.json` 里的规则解释、README 的“方法论”一节。
- 修改规则权重、规则逻辑或阈值（`src/shared/rules`、`src/shared/backtest.ts`）时，必须运行 `npm run eval -- --update` 并提交更新后的 `eval/baseline.json`，在 PR 描述中给出改动前后的命中率和超额收益。超额收益下降超过 0.05 个百分点且命中率提升不足 0.5 个百分点，或超额收益下降超过 2 个百分点的改动不会被合并，详见 [docs/ACCURACY.md](docs/ACCURACY.md)。
- 新增 IPC 通道时，在 `src/shared/ipc.ts` 中同时更新类型约定和白名单，并在主进程的处理函数里校验所有参数——类型在运行时并不存在。
- 所有界面文字都放进 `src/shared/i18n/locales/zh-CN.json`，不要写死在组件里。
- 渲染进程不直接访问网络或 Node API。

## 提交与 Pull Request

- 提交尽量小而聚焦，提交信息采用 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/) 风格，例如 `feat(rules): …`、`fix(data): …`、`docs: …`。
- Pull Request 请说明改了什么、为什么改、怎么验证的；涉及界面的改动请附截图。
- 用户可见的变化请在 `CHANGELOG.md` 的“未发布”一节补一行。

## 报告问题

- 缺陷和建议请提交 [Issue](https://github.com/404-Page-Found/ashareos/issues)，附上系统版本、应用版本、复现步骤，以及界面上显示的数据源错误信息。
- 安全问题请不要公开提交，按 [SECURITY.md](SECURITY.md) 处理。

## 许可

提交贡献即表示你同意以 [Apache License 2.0](LICENSE) 授权你的贡献。
