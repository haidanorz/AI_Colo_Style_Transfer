**简体中文** | [English](README.en.md)

# 基于先验图片的 AI 自动风格化调色修图

## 这个项目是干什么的

用相机拍完照片，往往还需要用 Photoshop 或 Lightroom 逐张调色，才能得到理想的视觉效果——这是一个费时费力的过程。

而这些照片里有大量场景重复、调色思路可以复用的片子，例如漫展的 cosplay 场照、不同地方出游的风景照。

本项目提供基于 AI 的方案：从先前的作品集中提取可复用的调色风格，自动适配到新的照片上，从而免去大量照片调色的工作量。

技术上说，它从一组**已调色的参考成片**中提取可审计的调色先验，再对一张**新照片**走多轮 Lightroom 真实渲染反馈，收敛到该照片自己的最优 Develop 设置。

适用于「有一批自己满意的成片，希望把这种处理习惯迁移到新照片」的场景，也适用于需要把调色决策留下证据链的工程环境。

---

## 效果示例

同一张照片的调色前后对比：

<p align="center">
  <img src="docs/assets/before-after-01.gif" width="360" alt="城市夜景调色前后对比">
  &nbsp;&nbsp;
  <img src="docs/assets/before-after-02.gif" width="360" alt="海边夜景调色前后对比">
</p>


---

## 为什么用语言 / 多模态 AI 处理纯视觉任务

目前 GitHub 和期刊论文上已经有不少基于 CV 模型和深度学习的自动化调色方案。本项目选择另一条路径，依据是作者的一个观点：

如摄影调色这类依靠师徒关系口口相传并训练的技能载体是言语和视觉的知识，而非大量的参数统计和数学拟合，且调色修图本身就是一个基于主观审美的 benchmark，不存在一致性标准，因此作者认为这类以言语为基础的技能习得可以利用大模型本身强大的语言能力和学习记忆库而非各类 CV 算法来实现。

此外，基于多模态大模型实现的这个方案还有另一个好处，即本方案的模型接口可以切换为任意模型的 API（如 ChatGPT、DeepSeek 等），随着模型能力的进步本方案的效果也许可以不断提升；对比于传统 CV 模型的架构难以升级，只能微调参数，本模型可以直接升级核心能力模块。

---

## 快速上手

项目有两种用法：**本地工作台**（看结果、点按钮）与**命令行 / MCP**（跑批、接自动化）。

### A. 本地工作台（推荐先看）

```bash
python -m pip install -r requirements.txt
python -m pip install -r colorui/requirements.txt
python -m colorui
```

需要 Python 3.10 及以上。浏览器打开 `http://127.0.0.1:8765/`（端口被占用时顺延）。
Windows 也可以双击 `colorui/start.bat`。

工作台只监听本机回环地址，不对外提供服务；浏览会话与指纹包是只读的，「调色」「建档」是显式写操作，见[第 4 节](#4-本地工作台-colorui)。

### B. 命令行

```bash
# 校验仓库自带的示例指纹包
python -m online_decode verify-package --package examples/sample_package

# 跑单测，确认环境正常（不需要 Lightroom）
python -m unittest discover -s online_decode/tests -t .

# 跑一张新照片（需要 Lightroom 插件，见第 5 节）
python -m online_decode run \
  --photo "D:/photos/IMG_0001.jpg" \
  --package examples/sample_package \
  --workspace "D:/decode_sessions" \
  --max-rounds 3 \
  --intent "保留天空层次"
```

### C. MCP 宿主

```bash
python -m pip install -r requirements-mcp.txt
```

在 MCP 客户端注册 `offline_profile/mcp_server.py` 与 `online_decode/mcp_server.py`，信任后新开会话。
工作台的「处理方式 → WorkBuddy Agent」就是这条路径的图形化入口。

---

## 目录

```text
.
├── offline_preprocess/     # 预处理：色彩管理、缩放、特征、pHash、校验
├── offline_profile/        # 离线建档：分析协议、分桶、统计、叙事、指纹包
├── online_decode/          # 在线解码：状态机、参数守卫、XMP、LR 反馈、MCP 工具
├── colorui/                # 本地工作台：调色 / 打包建库 / 只读浏览
├── docs/assets/            # README 用的效果图与界面截图
├── examples/
│   ├── make_sample_package.py   # 生成合成示例指纹包
│   └── sample_package/          # 已生成的示例包（全合成数据）
├── requirements.txt
├── requirements-mcp.txt
└── LICENSE
```

各算法模块的详细说明见其目录内 `README.md`。

---

## 1. 它由四部分组成

```text
参考成片 ──► offline_preprocess ──► 预览 + 客观特征 + 清单
                                          │
                                          ▼
                              offline_profile（编码）
                     单图分析 → 场景分桶 → 稳健统计
                                          │
                                          ▼
                              指纹包（draft，可校验哈希）
                                          │
新照片 ────────────────────────────────────┤
                                          ▼
                              online_decode（解码）
              scene 判桶 → brief 定目标 → n 轮 plan/evaluate
                    → 选最佳轮 → 恢复并导出
                                          │
                                          ▼
                              colorui（本地工作台）
                 浏览 / 发起调色 / 建档与打包 / 查看证据
```

| 阶段 | 包 | 输入 | 输出 |
| --- | --- | --- | --- |
| 预处理 | `offline_preprocess` | 成片目录 | sRGB 标准预览、客观特征 JSON、manifest/errors 清单 |
| 编码（离线建档） | `offline_profile` | 预处理产物 + 单图分析响应 | 全局签名、场景桶参数、桶叙事、指纹包 |
| 解码（在线调色） | `online_decode` | 新照片 + 指纹包 + Lightroom 反馈端口 | 逐轮 XMP、评价、最佳轮快照、成片与完整报告 |
| 工作台 | `colorui` | 上述产物 + 本机 Lightroom | 会话与包的可视化、显式发起的调色/建档操作 |

## 2. 编码：先验是怎么来的

1. 每张参考图由 Agent 看图，产出结构化的场景观察、视觉观察与编辑假设；响应先规范化再入库。
2. 按场景分桶（`natural_landscape` / `urban_architecture` / `street` / `indoor` / `still_life`），核心样本进桶，边缘样本只作关联。
3. 在同一桶内做稳健统计：中位数、四分位距、支持度、符号一致性；跨桶稳定的项升级为全局签名，桶内特有的项作为条件增量（delta），离散过大的项只记为 `prior_only`，不参与硬约束。
4. 桶级叙事由该桶的描述集合归纳而来，供解码时理解「这个桶的语言」，而不是机械套参数。
5. 导出指纹包：逐文件 SHA-256 + `package_hash`，任何文件被改动都会在校验时失败。

包内结构：

```text
sample_package/
├── package_manifest.json      # 逐文件哈希 + package_hash
├── fingerprint.json           # 解码端唯一需要读取的文件
├── global_signature.json      # 全局签名
├── profile.json               # 构建元信息
├── README.md
└── buckets/<bucket_id>/
    ├── profile.json           # 桶参数（published / wide_dispersion / withheld）
    ├── delta.json             # 相对全局的增量
    ├── stats.json             # 分位与离散度
    └── narrative.json         # 桶级叙事
```

### 小样本：单桶 pilot

不足以为每个场景单独成桶时（已提交 ≤ 20 张、正常聚合没有形成任何桶），`offline_profile`
会退化为 **`small_sample` 单桶**：

- 全部已提交图片进同一个桶，不再按场景拆分；
- 生成一套 **pilot 全局基线**，`application_ready=false`、`cross_scene_invariant=false`；
- 解码时任何场景都匹配不到包内桶，按设计回退到 global；
- 它是一套统一的风格倾向，不具备场景差异化，也不应被当作稳定风格。

## 3. 解码：闭环怎么走

1. `scene`：只给原图，判场景桶；这一轮看不到桶参数，避免先验污染分类。
2. `brief`：给出该桶锚点、宽离散先验与叙事，模型交 `preserve / goals / avoid / initial_xmp`。
3. `plan`：第 2 轮起交完整 XMP；控制器做字段白名单、值域、参考带宽与类型校验，拒绝项写进台账。
4. `evaluate`：每轮由 Lightroom 真实导出预览，模型按可核验指标给 verdict 与 improvement。
5. 选最佳轮（不是最后一轮），恢复快照并导出原尺寸成片；全程哈希链闭合才认一轮。

### 轮数由用户固定

`max_rounds` 只是上限，模型可以用 `stop_and_select`、`no_progress`、`regression` 提前结束。
需要「跑满 N 轮」时，把 **`min_rounds` 设为与 `max_rounds` 相同**：

- 第 N 轮之前只接受 `abort`，其他停止理由一律忽略；
- 到第 N 轮后再选最佳轮；
- 工作台的「轮数」就是这么传的（1–5 轮），模型不能自行决定跑几轮。

命令行 / MCP 仍可只给 `max_rounds`，保留原有的早停行为。

## 4. 本地工作台 `colorui`

`colorui` 是一个只监听 `127.0.0.1` 的本地 Web 工作台（Starlette + 原生 JS，无构建步骤），
把三段算法串成可点的界面，同时提供只读的证据浏览。

### 4.1 页面与写入边界

| 页面 | 能做什么 | 是否写盘 |
| --- | --- | --- |
| 总览 | 会话/成品/包数量、最近会话、插件心跳 | 否 |
| 调色 | 选照片、选包、意图、轮数、强度，发起一次会话 | 写会话目录，驱动 Lightroom |
| 会话 | 列表、筛选、详情、A-B 对比、台账、评价、指标、下载成片/报告 | 否 |
| 指纹包 | 包元信息、桶分布、来源图片数；维护「包根目录」 | 只写本机配置 |
| 建档 | 预处理 → 构建与分析收口 → 打包 | 写预处理/构建/包目录 |
| 设置 | 数据源、LR 桥接目录、处理方式与 API、环境自检 | 写本机配置 |

浏览与下载不会改动会话或包；调色和建档的每一步都由按钮显式触发。

### 4.2 两种处理方式

设置页的「处理方式」二选一：

| | 外部 API | WorkBuddy Agent（MCP 宿主） |
| --- | --- | --- |
| 谁看图/判断 | 你填的 OpenAI 兼容视觉模型 | 宿主会话里的 Agent |
| 需要 API Key | 是 | 否 |
| 调色按钮 | 开始调色（界面直接跑） | 复制调色指令 |
| 建档按钮 | 开始构建并分析（自动收口） | 开始构建并复制指令 / 复制分析收口指令 |
| 进度来源 | 服务端任务 + 界面轮询 | 会话/构建目录的落盘状态 |

Agent 模式不调用任何模型：界面只负责准备参数、复制调用说明（`decode_start → decode_next →
decode_submit` 或 `profile_tasks → profile_submit → profile_finalize`），执行完回界面刷新即可。
后端在 Agent 模式下会拒绝直接运行，避免空跑。

### 4.3 建档流程已合并

原来的「启动构建」「自动分析」「收口」三个按钮合并为 **「构建与分析收口」**：

- 外部 API：建任务 → 逐张分析 → 全部提交后自动收口，不需要再点一次；
- Agent：先建任务，再复制一条包含收口的指令；
- 收口会同时生成 `profile.json` / `global_signature.json`；若构建已 finalize 但缺档案，
  界面提供「补生成档案（聚合）」；
- 小样本（≤ 20 张）自动走单桶 pilot，见第 2 节。

### 4.4 启动与配置

```bash
python -m pip install -r colorui/requirements.txt
python -m colorui            # 默认 8765，端口占用时顺延
python -m colorui --port 9000 --no-open
```

- Windows：`colorui/start.bat`，可用 `COLORUI_PYTHON` 指定解释器；
- 配置保存在 `colorui/config.json`（已 gitignore），**仓库不内置任何 API 地址或密钥**；
- 设置首次保存后即生效，不需要重启；
- 工作台是本地工具，不要绑定到公网地址。

### 4.5 界面

<p align="center"><img src="docs/assets/ui-decode.png" width="900" alt="调色页"></p>
<p align="center"><sub>调色：选照片、指纹包、意图、固定轮数与强度（图中为 WorkBuddy Agent 模式）</sub></p>

<p align="center"><img src="docs/assets/ui-build.png" width="900" alt="建档页"></p>
<p align="center"><sub>建档：预处理 → 构建与分析收口 → 打包</sub></p>

<p align="center"><img src="docs/assets/ui-packages.png" width="900" alt="指纹包页"></p>
<p align="center"><sub>指纹包：元信息、桶分布与包根目录</sub></p>

---

## 5. 真机反馈依赖

在线解码的 `evaluate` 阶段需要 Lightroom 的真实导出与读数，由配套插件提供：

- 仓库：[AI-generated-xmp-file-interface-plugin-for-lightroom-cc](https://github.com/haidanorz/AI-generated-xmp-file-interface-plugin-for-lightroom-cc)
- 组件：Lightroom Classic 插件（写 Develop 设置 / 渲染预览 / 恢复快照 / 导出）+ 本地 MCP 接口
- 没有插件时可以跑全部单元测试与 Golden 回放（假端口），但不能产出真实成片

工作台需要填「LR 队列目录」与「LR 桥接目录」；调色前会先探活一次（最多 20 秒），
Lightroom 未打开或监听未启动会直接报错，不会产生无效会话。

## 6. 测试

```bash
python -m unittest discover -s offline_preprocess/tests -t .
python -m unittest discover -s offline_profile/tests -t .
python -m unittest discover -s online_decode/tests -t .
```

共 **249 项**，不需要 Lightroom。覆盖预处理、Schema 与规范化、分桶与划分、稳健统计、
小样本单桶、参数守卫、哈希链、固定轮数与早停、恢复与 Golden 回放、MCP 工具链。

工作台是本地集成层，目前没有自动化 UI 测试；界面行为（按钮守卫、复制指令、下载原图）
以手工验证为准。

## 7. 边界与诚实声明

- 指纹包默认 `status=draft`、`application_ready=false`；在线解码只应将其作为 **pilot 先验**，不声称复现摄影师的稳定风格。
- 固定轮数不是「保证更好」：跑满 N 轮后仍然只是从 N 轮里选最佳，不保证一定优于已有成片。
- `small_sample` 单桶只有一套全局倾向，没有场景差异；样本足够时应重新按场景建档。
- 解码不保证可复现：同一张图两次运行可能走不同轮次，这是反馈闭环的预期行为，不是缺陷。
- 参数写入有硬闸门：字段不在清单、类型不符、超出参考带宽、接口写不进的项一律拒绝，并逐条记录原因。
- 曲线与局部蒙版不在模型可控范围内；需要时走快照恢复。
- 所有图像处理只读输入、只写输出目录；预览默认剥离 EXIF/GPS。
- 工作台不内置模型与密钥，也不会自动唤起宿主；Agent 模式始终需要人工粘贴指令。

## 8. 许可

MIT，见 [LICENSE](LICENSE)。
