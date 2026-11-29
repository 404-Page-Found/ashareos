# 安全策略

## 支持的版本

项目处于早期阶段，只对最新发布的版本提供安全修复。

## 报告漏洞

**请不要在公开的 Issue 中报告安全问题。**

请使用 GitHub 的私密漏洞报告：在仓库的 [Security → Report a vulnerability](https://github.com/404-Page-Found/ashareos/security/advisories/new) 页面提交。如果该入口不可用，请通过维护者的 GitHub 主页（[@404-Page-Found](https://github.com/404-Page-Found)）私下联系。

报告时请尽量包含：

- 受影响的版本和操作系统；
- 问题描述和可能的影响；
- 复现步骤或概念验证。

这是一个由志愿者维护的项目，我们会尽力尽快确认并答复，但无法承诺固定的响应时限。修复发布后，如你愿意，我们会在更新说明中致谢。

## 范围

特别欢迎以下方面的报告：

- 渲染进程突破隔离（`contextIsolation`、沙箱、IPC 白名单）访问 Node 或系统能力；
- 来自行情数据源或导入的 CSV 文件的恶意内容导致代码执行、任意文件读写或界面注入；
- 自动更新流程可被利用来安装非本仓库发布的程序；
- 主进程访问了白名单之外的网络地址。

以下不属于安全漏洞，请走普通 Issue：预测不准确、行情数据延迟或错误、第三方数据源不可用。

## 关于安装包签名

目前发布的安装包可能没有代码签名（见 README 的“安装”一节）。请只从本仓库的 [Releases](https://github.com/404-Page-Found/ashareos/releases) 页面下载。
