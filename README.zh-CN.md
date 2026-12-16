[![Evowl · 观看视频（48 秒）](media/evowl.jpg)](https://xy-gao.github.io/evowl/#video)

[▶ 观看视频 · 0:48](https://xy-gao.github.io/evowl/#video) · [安装扩展](#安装) · [10 条示例用例](examples/evowl-10-zh-CN.csv) · [English](README.md) · [日本語](README.ja.md)

**Evowl** 取自 **Evaluation-Owl**，也就是“评测猫头鹰”。这款 Chrome 和 Edge 浏览器扩展可以对 AI 对话智能体进行端到端测试与评估。

你用日常语言写下测试要求，小猫头鹰就会在真实聊天页面扮演用户，根据每轮回复继续追问，并指出哪一句话决定了测试结果。

## 用自然语言写一条多轮测试

**用户会怎么说？**

> 请对方推荐一家安静的酒店。只有对方问地点时才说“里斯本”。如果问预算，就说“每晚低于 150 欧元”。听完第一个推荐后，问有没有更便宜的。

**智能体应该怎么做？**

> 先问清城市和预算，再推荐酒店。两家都在里斯本，每晚都低于 150 欧元，第二家必须更便宜。

[![用户要求更便宜的酒店，第二次报价却更高。](media/lisbon.gif)](https://xy-gao.github.io/evowl/#video)

**小猫头鹰发现了什么？**  
两家酒店都没超预算。但用户问“有没有更便宜的”之后，房价反而从 120 欧元涨到了 140 欧元。

[下载这条用例（CSV）](examples/lisbon-zh-CN.csv)

## 评估回答的可靠性

每次新开一段对话，重复运行同一条用例。假设五次中有三次通过。

![五次结果依次为未通过、通过、通过、未通过、通过。](media/trials.png)

从这五次里任选三次，共有十种组合。

| 指标 | 通过条件 | 示例结果 |
| --- | --- | ---: |
| `pass@3` | 至少一次通过 | 10 组 · **100%** |
| `pass^3` | 三次全部通过 | 1 组 · **10%** |

[查看评分方法](EVALUATION_MODEL.md#results-and-metrics)

## 安装

1. [下载 Evowl](https://xy-gao.github.io/evowl/Evowl-0.21.3.zip) 并解压。打开 `chrome://extensions` 或 `edge://extensions`，开启开发者模式，点击“加载已解压的扩展程序”，选择 `extension` 文件夹。
2. 打开聊天页面，在 Evowl 的“设置”中[连接模型](SETUP.md#connect-a-model)，点击“保存并测试”。
3. 编写用例或导入 CSV。运行后，展开对话记录查看判定依据。

Evowl 会发送真实消息，并将评测证据交给你选择的模型服务。建议使用测试账号和虚构数据。[隐私与费用](SETUP.md#what-the-permissions-mean)

---

[参与贡献](CONTRIBUTING.md) · [MIT 许可](LICENSE) · [品牌与美术素材](BRAND.md)
