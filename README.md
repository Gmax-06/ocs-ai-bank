# ocs-ai-bank

[![ci](https://github.com/Gmax-06/ocs-ai-bank/actions/workflows/ci.yml/badge.svg)](https://github.com/Gmax-06/ocs-ai-bank/actions/workflows/ci.yml)

**把任意 OpenAI 兼容的大模型接成 OCS 网课助手的题库。**

OCS（online-course-script）的「题库」是一个插件机制：它把题目 `POST` 给一个 URL，
用一段 `handler` 解析返回结果，然后自己匹配选项、填答案、提交。本项目就是那个 URL 的
本地实现——不用买题库、不用登录第三方接口，题目直接喂给你自己的模型（DeepSeek / Qwen /
GLM / 本地 Ollama / 任何 OpenAI 兼容网关都行）。

```
OCS 脚本 ──POST /search──> 127.0.0.1:18321 ──> 你的模型 ──> 答案
   │                                                          │
   └──────────── 匹配选项 / 点选 / 填空 ←─────────────────────┘
```

## 特性

- **零依赖**：一个 `server.mjs`，Node 18+ 直接跑，不用 `npm install`
- **四种题型**：单选 / 多选 / 判断 / 填空，答案格式已对齐 OCS 的解析器
- **支持图片题**：声明 `images` 字段后，OCS 会把题目里的图片转成 data URL 发过来，交给视觉模型
- **本地缓存**：同一道题只问一次，省钱也提速
- **并发控制 + 失败重试 + 多模型降级**：推理模型偶发空返回会自动重试，再不行切备用模型
- **可观测**：所有问答写进 `logs/bank-<date>.log`，含置信度、模型、耗时
- **Windows 自动启动**：登录计划任务 + 启动文件夹，守护进程负责「服务挂了拉起来、
  OCS 退出时补写配置」

## 快速开始（Windows）

```powershell
git clone https://github.com/Gmax-06/ocs-ai-bank.git
cd ocs-ai-bank

copy config.example.json config.json
# 编辑 config.json：填 baseURL / model / apiKeyEnv

setx DEEPSEEK_API_KEY sk-xxxx        # 或者把 key 直接写进 config.json 的 apiKey
# 新开一个终端让环境变量生效

powershell -ExecutionPolicy Bypass -File install.ps1
```

`install.ps1` 会：启动服务 → 写启动脚本 → 注册登录计划任务 → 把题库配置写进 OCS。
**最后重启一次 OCS Desktop**，进任意网课页面，脚本面板的「题库配置」里应该能看到
`AI 题库 (ocs-ai-bank)`。

## 手动安装（任意系统）

```bash
cp config.example.json config.json      # 改模型配置
export DEEPSEEK_API_KEY=sk-xxxx
node server.mjs                          # 终端 1：题库服务

node apply-config.mjs                    # 写入 OCS 配置（会备份）
# 或：node apply-config.mjs --print      # 打印 JSON，自己在 OCS 里粘贴
```

然后重启 OCS。服务端本身是跨平台的；只有自动启动脚本是 Windows 专用。

## 配置

`config.json`：

| 字段 | 说明 |
| --- | --- |
| `host` / `port` | 监听地址，默认 `127.0.0.1:18321`，别改成 `0.0.0.0`（等于把答题接口暴露到局域网） |
| `concurrency` | 同时请求模型的并发数 |
| `timeoutMs` | 单次模型请求超时 |
| `primary` | 主模型：`baseURL`（OpenAI 兼容的 `/chat/completions`）、`model`、`apiKeyEnv` 或 `apiKey`、`supportsImage`、`temperature`、`maxTokens` |
| `fallbacks` | 备用模型数组，按顺序降级 |

`supportsImage: true` 才会接图片题；纯文本模型（如 `glm-4-flash`）要设成 `false`，
否则图片请求会失败。

本地模型（Ollama）示例：

```json
{
  "primary": {
    "baseURL": "http://127.0.0.1:11434/v1/chat/completions",
    "apiKey": "ollama",
    "model": "qwen2.5:14b",
    "supportsImage": false
  }
}
```

## 三种接入方式

1. `node apply-config.mjs`（推荐）——直接改 OCS 的 `config.json`，自动备份，幂等。
2. `node apply-config.mjs --print`——打印题库 JSON，粘到 OCS 脚本面板
   「⚙️ 全局设置 → 题库配置」里。
3. OCS 桌面版：左侧 **设置 → 通用设置 → OCS 配置**，把 JSON 粘进去。

> 写入时会把 `openSync` 打开。这意味着 OCS 里的题库配置变成只读（显示"已同步"），
> 想手动改就双击解锁，或去桌面端改。`apply-config.mjs` 会保留你原有的其它题库条目。

## 边界与已知限制

- **OCS 启动时才读配置**。改完 `config.json` 必须重启 OCS；`watch.mjs` 会在 OCS
  退出后帮你把配置补写回去（OCS 退出时会用内存里的状态覆盖配置文件）。
- **考试页面**：OCS 对超星等平台的考试走「整卷预览」模式，能自动点选，但
  **是否提交**由 OCS 自己的开关控制，本服务只管给答案。
- **准确率**：模型不是题库，"下列哪些"这类多选最容易错。日志里有置信度，可以事后核对。
- **图片题**：需要视觉模型；OCR 占位符由 OCS 生成，公式密集的题目仍可能读错。
- 一个进程服务所有页面，端口冲突时会自动退出（可改 `port`）。

## 排错

| 现象 | 处理 |
| --- | --- |
| 面板显示"题库连接失败" | 先 `curl http://127.0.0.1:18321/health`；再试 `node apply-config.mjs --type fetch`（GM 请求被拦时用页面 fetch） |
| 提示"暂不支持图片" | 说明题库配置里没有 `images` 字段，用最新版 `apply-config.mjs` 重新写入并重启 OCS |
| 改了 `config.json` 后服务起不来 | 多半是记事本存成了带 BOM 的 UTF-8，用 `node -e "JSON.parse(require('fs').readFileSync('config.json','utf8').replace(/^\uFEFF/,''))"` 验证 |
| 开机后服务没起来 | `Get-ScheduledTask OCS-AI-Bank-Logon` 看状态；`.vbs` 必须是 ASCII + CRLF，带 BOM 会被 VBScript 拒绝 |
| 答案格式不对 | 看 `logs/bank-*.log` 里的 `raw` 字段，是模型原始输出 |

## 免责声明

本项目只提供「把模型接到 OCS 题库协议上」的技术实现，本身不包含任何题库数据。
请把它用于**自测、复习、校验答案**等场景，并遵守你所在学校的学术规范与平台条款。
因使用本工具产生的任何后果由使用者自行承担；作者与 OCS 项目无任何关联。

## License

MIT