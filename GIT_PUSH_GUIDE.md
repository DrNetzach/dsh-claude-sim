# Git / GitHub 推送指南

仓库已经创建：

**https://github.com/DrNetzach/dsh-claude-sim**

当前状态：`package.json` 里的仓库地址已填好，`origin` 已配置为 SSH，本地 `main` 已跟踪 `origin/main`；v0.1.0 首次提交 `9252aff` 已推送。下面保留完整流程，首次推送已完成，后续更新可直接从第 3 步开始。

> 不要提交 `.internal/`、`.dsh/`、真实扫描/报告、配置备份、密钥或任何本机路径。`.gitignore` 已覆盖这些内容，下面的 `git status` 检查不要跳过。

---

## 1. 设置 Git 身份

当前机器没有配置 `user.name` / `user.email`，直接 commit 会失败。在项目根目录执行：

```powershell
cd C:\path\to\dsh-claude-sim
git config user.name "你的名字"
git config user.email "你的 GitHub 邮箱"
```

如果这台机器只给这个项目用，也可以加 `--global`；不确定就用局部配置。

---

## 2. 检查仓库地址

`package.json` 已指向：

```json
"repository": { "url": "https://github.com/DrNetzach/dsh-claude-sim.git" },
"homepage": "https://github.com/DrNetzach/dsh-claude-sim#readme",
"bugs": { "url": "https://github.com/DrNetzach/dsh-claude-sim/issues" }
```

确认 remote：

```powershell
git remote -v
```

当前仓库使用 SSH（`git@github.com:DrNetzach/dsh-claude-sim.git`）；本机已配置可用的 SSH key。若你更习惯 HTTPS，也可以改成 `https://github.com/DrNetzach/dsh-claude-sim.git`，两种方式都能推。

预期：

```text
origin  git@github.com:DrNetzach/dsh-claude-sim.git (fetch)
origin  git@github.com:DrNetzach/dsh-claude-sim.git (push)
```

如果以后改仓库名，把 `package.json` 三处 URL 和 remote 一起改掉。  
`private: true` 先保留：本仓库只做 GitHub 预览，不准备 `npm publish`。

---

## 3. 提交前检查

```powershell
git status --short
```

确认列表里**没有**这些内容：

- `.internal/`
- `reports/`、`backups/`、`scans/`、`audit/`
- `node_modules/`
- `.env`、任何 token/密钥
- `C:\Users\...` 之类的个人路径文件

如果看到不该提交的文件，先停下来，不要 `git add -f`。

---

## 4. 提交并推送

首次 `v0.1.0` 已推送；以后改完代码用：

```powershell
git add .
git status --short
git commit -m "release: v0.1.0 preview"
git push -u origin main
```

说明：

- 远端初始化 README 只在 `origin/main` 的初始 commit 里；本地 `main` 已经基于它，正常 push 是 fast-forward，不需要 `--force`。
- 如果推送时提示 non-fast-forward，先执行 `git pull --rebase origin main`，解决冲突后再 `git push -u origin main`。
- 不建议对这个仓库使用 `git push --force`。

---

## 5. 推送后检查

1. 打开 GitHub 仓库，确认 `README.md`、`LICENSE`、`package.json`、`lib/`、`test/`、`.github/workflows/ci.yml` 都在。
2. 打开 **Actions**，确认 `CI` 在 `windows-latest`、Node `20` 和 `22` 上跑过 `npm test`。
3. 仓库 **Settings → Security → Private vulnerability reporting** 建议开启，配合 `SECURITY.md`。
4. 如果要发 Release：
   ```powershell
   git tag -a v0.1.0 -m "v0.1.0 preview"
   git push origin v0.1.0
   ```
   然后在 GitHub **Releases → Draft a new release** 选择 `v0.1.0`，标题写 `v0.1.0 预览版`，说明可直接引用 `CHANGELOG.md`；不需要上传构建产物（零依赖 Node 项目）。

---

## 6. 发布前最后自检

```powershell
npm test
npm run test:smoke
```

- `npm test`：纯单测，不依赖 DSH。
- `npm run test:smoke`：Windows + DSH 0.2.x 真机冒烟；没有 DSH 时部分用例会自动 SKIP。

预期：

- `npm test`：**4/4 套通过**（`verify` 内 10 项全过）。
- `npm run test:smoke`：**2/2 套通过**；若本机没有 DSH，会看到 SKIP，不是失败。

已知限制（不是测试失败）：

- 没有可关联代理出口日志时，`N3`/`N4` 会保持「未取得」，`coverage 4/10`、风险「证据不足」，D6 不保证通过。
- v0.1.0 全链路默认脱敏，不提供完整 IP 展示开关。
- M6 主动退出不会硬锁；只有耐心归零的惩罚式结束才硬锁。
- `desktop` profile 由 DSH Desktop 应用独占，CLI 不能安装；当前 Web 体验使用 `web` profile。

---

## 7. 常见问题

**Q：`git status` 出现意外文件？**  
先别 `git add .`，把具体路径发出来确认；不要强推 `.internal/` 或本机数据。

**Q：推送要求登录？**  
用 Git Credential Manager 或 GitHub PAT；不要把 token 写进仓库、README 或远程 URL。

**Q：CI 失败但本机 `npm test` 通过？**  
看 Actions 日志的 Node 版本和失败用例；当前 CI 只跑 `npm test`，不跑 `test:smoke`（smoke 需要本机 DSH，不适合托管 CI）。

**Q：我想发 npm 包？**  
先把 `package.json` 的 `private` 改为 `false`，确认包名 `dsh-claude-sim` 可用，再加 `publishConfig`；这会改变发布形态，建议另开一次发布流程。
