# 跨玩法工作流与验收

后续规则系统、模块组合、阶段调整和回归结果见 [通用规则路线图](通用规则路线图.md)。

## 项目迁移

3D 项目的七阶段和原有检查 ID 保持可用。通用检查覆盖脚本、运行、项目校验、引用、资产、性能和发布。关卡流程用 flow-review，打磨用 goal-review，均需要实测证据和确认。专项能力由模板的 design/workflow.json 提供，引擎核心不按模板名分支。2D 沿用原有检查。

旧 3D 项目如果没有 features，升级后将使用通用清单。已有完成记录不会回退。读 project_status 返回的 workflow.features、availableFeatures、checks。需要保留专门的约束时用 workflow_update(action="configure") 传完整列表和 reason，可撤销。重新启用已取消的专项检查时，需要重新确认。历史阶段如需复查，用 back 或 goto。

- 新建塔防启用 tables。
- 新建动作肉鸽启用 tables、navigation、procedural、timedClear、mortality。大厅不承担地牢的路径验收。
- 空白 3D 从通用清单开始。能力与参数示例见 [创作指引](../../skills/aige-guide/references/acceptance.md)。

## 复现

构建后运行 `node tools/e2e-acceptance.mjs`。它用真实 MCP 新建一个临时空白项目，运行经营规则，再在同一项目切换到解谜规则，验证脚本更新、专项检查切换和模拟报告。模拟结果见 job.result.assessment 和项目 .aige/sim 下的对应报告。只有传入 targets 才生成验收结果。该结果不自动替用户确认阶段。

| 规则 | 本次验证 |
|---|---|
| 五日经营结算 | 12 局平均期末余额 59.5，全部结算，无超时。相同种子把下限提高到 1000，结果不通过 |
| 转盘解谜 | 30 局全部完成，平均操作 4.667 次，无超时 |

这是无头规则验证，未验证完整游戏的画面、交互体验或难度。两次独立的 gpt-5.6-luna 低推理试验只生成工具参数。第一轮漏掉 configure 并传错 metrics，第二轮混淆列出 Bot 与执行模拟，把 count 映射到 values。补充参数示例、冲突拦截和同名指标提示。端到端用例执行的是修正后的参数，尚未证明轻量模型可以独立通过。
