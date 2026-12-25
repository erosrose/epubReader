# Leader 单元测试补正记录（2026-12-25）

- 正确命令（仅 `tests/*.test.mjs`）：`node --test tests/*.test.mjs`（本机默认 Node `v26.15.1`）
- 结果：`unit-node26.log`，`tests 131 / pass 131 / fail 0`，退出码 0。
- 说明：`leader-commands.log` 第 5 行那条命令误把类型夹具 `tests/type-tests.ts` 交给 Node（该文件是 `tsc` 的类型断言夹具，不是运行时测试），输出 `tests 132 / pass 131 / fail 1`、退出码 1；失败项仅为 `tests/type-tests.ts`（`ReferenceError: readOnlyBus is not defined`）。类型夹具由已通过的 `./node_modules/.bin/tsc -p tsconfig.type-tests.json --noEmit`（RC=0）执行。
- 跨 Node 版本只读复查（同一份 dist / fixtures / tests，未改任何代码）：
  - Node `v26.15.1`：131/131，RC=0（`unit-node26.log`）。
  - Node `v24.1.0`（`/opt/homebrew/bin/node`）：124/131，7 项失败，RC=1（`unit-node24.log`）。失败为 `windows-1252` 5 项、`gbk-fourbyte` 1 项、`ISO-8859-1 ... windows-1252 stays separate` 1 项。
  - Node `v22.14.0`（nvm）：124/131，同样的 7 项失败，RC=1（`unit-node22.log`）。
  - 根因（只读复现）：Node 26 的 `new TextDecoder('windows-1252')` 对 0x80/0x96 输出 `€`/`–`，Node 24/22 输出 U+0080/U+0096（WHATWG 映射与系统 ICU 差异）；Node 26 的 `new TextDecoder('gbk')` 接受四字节 GB18030 序列（`95 32 82 36` → 𠀀），Node 24/22 的 `gbk` 解码器拒绝（`gb18030` label 在 Node 24 上可正常解码）。
- 影响：M0a 门禁证据环境为 Node 26.15.1；README 声称 “Node ≥ 22”，在 Node 22/24 下 7 项编码单测失败。属 M0b 前需处理的兼容项（确定 Node baseline 或补确定性 windows-1252 / gb18030 解码 fallback），不改变 Expert 的通过结论。
