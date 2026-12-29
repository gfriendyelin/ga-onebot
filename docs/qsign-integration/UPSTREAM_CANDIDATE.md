# NTQQ 上游检查

结果：review

[查看完整差异](https://github.com/linyuchen/lucky-lillia-plugin-ntqq-protocol/compare/5fc5e0c35e87ecb3e12a52afe9e410ea540bebde...2d590bb4dd1e712d68026164ccf522115870e1c4)

基线 5fc5e0c35e87ecb3e12a52afe9e410ea540bebde

目标 2d590bb4dd1e712d68026164ccf522115870e1c4

本次涉及 7 个路径。禁止自动合并。

整批检查，包含中间提交。函数和调用名取自差异行及上下文，仅作为审查线索。

| 路径 | 判断 | 符号或调用 |
| --- | --- | --- |
| `CHANGELOG.md` | 未列入普通范围 | — |
| `package-lock.json` | 协议、配置、Native 或依赖 | — |
| `package.json` | 协议、配置、Native 或依赖 | — |
| `src/ntqqapi/helper/messageParsing.ts` | 普通 | parseElements, result.some, trim, fallback, result.filter |
| `src/universal/utils.ts` | 覆盖文件三方合并，已合入候选 | decodeElement, hasMarkdown, data.elements.some, Boolean, trim, buffer.push, h.text |
| `src/version.ts` | 未列入普通范围 | version |
| `test/unit/ntqqapi/markdownFallback.test.ts` | 增删或改名 | describe, it, mdBytes, Msg.MarkdownExtra.encode, parsed, parseElements, expect, toHaveLength |
