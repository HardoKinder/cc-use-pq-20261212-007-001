# 山地公共艺术提示牌

离线处理虚构的户外展场路线、节目和字幕审核。所有底稿和编排均为合成资料。

```sh
npm ci
npm test
npm run acceptance
npm run acceptance:withdrawal
node dist/src/main.js --help
```

输入文件由记录分隔符、十进制 UTF-8 字节长度、竖线、JSON 片段和行结束符组成。读入块可以从任意字节切开。损坏记录留有精确位置，后续完整记录仍可入档。

路线、活动和字幕采用各自的版本与证据。牌面只显示独立审核通过且当前路线允许的内容，缺失翻译时可使用相同活动的合规中文稿。需要返修、过期或相互冲突的材料保留明确候选。交付保留原始记录范围，并检查输出字节额度与独立复验。

撤下通知是独立的 `withdrawal` 记录（兼容 `retraction`、`takedown`、`recall`、`revocation` 类别名），按 `区域/撤下/节目/版本/语言` 归档。只有帧完整、目标语言已有哈希匹配且独立审核通过的证据、签发人正是该版本审核人的通知才判为 `effective`，并把对应牌面行记为 `caption withdrawn`（携带通知的 `source/ordinal/from/to/payloadHash` 字节证据）。签发人不符记 `unqualified`，哈希或目标版本过时记 `stale`，同一范围多条不同通知记 `contested`，缺少审核证据记 `unsupported`；截断或 schema 损坏的通知只产生诊断，绝不能撤下已有证据的语言。未受影响的独立语言继续出牌、可单独 `save` 与 `verify`。`withdrawals CHUNK AREA LIMIT SOURCE...` 输出分类登记与每条决定的实际字节位置；分批每批不超过 8 MiB，单字节、半个多字节字符与任意小块调度下牌面和诊断逐项一致。
