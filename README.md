# RPG Dice · 通用随机骰子 v1.1.0

SillyTavern 客户端扩展。唯一工具 `rpg_roll` 生成真实随机点数并保留聊天内记录。AI 根据世界书自行计算战斗、经验、等级、属性检定、吸血、BUFF、道具等全部游戏机制；本插件不包含任何 RPG 数值规则。

## v1.1.0：历史骰子压缩与止循环

- 默认仅保留当前玩家回合的完整工具调用。之前已有正文结算、且之后已有新玩家消息的 RPG 专属工具调用，在实际 Chat Completion 请求中替换为用途、骰式、点数与批次摘要；重复摘要去重。可额外保留 0–10 个最近回合或关闭压缩。
- 仅处理匹配的完整 rpg_roll 调用/结果对；当前回合、旧回合未结算记录、混有其他工具的调用及不完整记录保持原状。不修改角色卡、聊天正文、chatMetadata 原始骰子档案、旧存档或原随机算法。
- 请求前事件中，只有本请求唯一注册工具是 rpg_roll 时，才将强制调用改为 auto。连续两个独立工具记录返回同一批次、相同用途及点数且最新为 replayed:true 时，将下一次请求设为 tool_choice:none，以尝试结束循环。不同批次依然正常执行；多工具请求不强制切换。止循环可关闭。
- 可选隐藏已经完成的历史骰子卡片；原 JSON 随时恢复显示，全部骰子记录仍可复制。
- 新工具描述和世界书规则明确何时结束工具调用。更新后可以重新复制规则到旧世界书。
- 压缩发生在酒馆完成上下文选择之后、实际发出请求之前，减少渠道收到的历史工具 token，但不会改变酒馆本地已计算的上下文预算。需要支持 CHAT_COMPLETION_SETTINGS_READY 的 Chat Completion 版本；代理如重写 tool_choice，仍需渠道配合。实际 Gemini 渠道与真机需测试。

## 安装 / 更新

1. 酒馆扩展管理安装或更新 https://github.com/OOJL/RPGmengxiang ，刷新页面。
2. 在聊天的 RPG Dice 面板勾选启用。旧版已启用的聊天默认沿用启用状态。
3. Chat Completion 设置打开 Enable function calling；API 需要支持工具调用。
4. 用 worldbook-replacement.txt 替换旧的 RPG engine 工具指令（或面板复制规则）。恢复完整战斗、经验、升级、BUFF等世界书规则；旧版已删除公式的精简条目不足以指导 AI。保留原装备及技能的静态骰式。用 noncombat-rules.txt 替换旧非战斗条目。将其他条目中的动态 roll 宏改为 rpg_roll 调用规则。

## 使用

示例调用：

```json
{"batch":1,"dice":[{"purpose":"第一击命中","sides":20,"count":1},{"purpose":"第一击武器伤害","sides":8,"count":1},{"purpose":"第一击技能伤害","sides":10,"count":2}]}
```

示例返回（仅示意）：

```json
{"ok":true,"batch":1,"dice":[{"purpose":"第一击命中","sides":20,"count":1,"rolls":[13]},{"purpose":"第一击武器伤害","sides":8,"count":1,"rolls":[5]},{"purpose":"第一击技能伤害","sides":10,"count":2,"rolls":[2,7]}],"replayed":false}
```

骰子来自浏览器 crypto.getRandomValues，并使用拒绝采样消除取模偏差。按目的、骰组顺序返回。相同玩家消息内相同批次精确复用；修改已经生成的批次会返回原记录及错误，不会新投。相同用途不能出现在多个批次。新用途可在后续批次继续投骰。每组1-100枚、面数1-1000000，每批最多200枚、40组，每条玩家消息最多500枚及32批。

面板显示当前消息完整骰子记录，可复制全部聊天骰子记录。模型必须遵守世界书的绑定和使用顺序；程序不能判断模型是否虚构新用途、跳过结果或算错剧情，因此记录可用于核对。

## 迁移

v1.0 只注册 rpg_roll。v0.2 的旧战斗存档及聊天内容保留，不再读写旧战斗状态。旧版代码见 commit d4f8a1563fdd10fa8d9f821da7de9f20bec63556。历史骰子通过独立的 chatMetadata 键 rpg_dice_v1 保存，不跨聊天共享。同一条用户消息由位置、发送时间、原文标识；编辑用户消息属于新的判定输入。

## 开发

Node.js 22，运行 npm test。实际 SillyTavern + Gemini 代理的 Function Calling 兼容性需在设备上测试。
