# 展陈言语证据工作台

工作台供文史展览编辑核对展板、馆藏摘录、访客来信和情景脚本中的说话人、年代与主张。默认人物、关系和示例文稿为合成资料。程序适用于本地已整理的文稿，采用确定性的有限语法。它将归属不明或材料冲突交给编辑复核。

## 运行

需要 Node.js 22.16 以上的 22 系列和锁定的开发依赖。

- `npm run build` 编译程序。
- `npm test` 检查文本坐标、引语语境、词法判断、查找、复核和归档。
- `npm run acceptance` 在独立服务进程上完成导入、查找反证和校验证据包。
- `EXHIBIT_DB=./desk.sqlite PORT=8080 npm start` 运行本地工作台。省略数据库时为内存档案。
- `npm run archive -- --help` 查看离线命令。读写 SQLite 的命令共用同一个 `EXHIBIT_DB`。

HTTP 服务仅监听回环地址，面向同一办公机上的受信操作者。证据包的摘要用于比较内容，接收人应另行核对可信的来源摘要。可用 `EXHIBIT_REGISTRY` 指定人物和谓词 JSON。每个档案库固定一份词表，可在另一库试用新版。

## 输入

登记文稿时传入 `id,revision,parent,title,text,kind,lineage,passages,cues`。版本从 1 开始，之后的 parent 为紧邻的上一个版本。相同来源的转载由编辑登记同一 lineage。对照相同人物不表示两条材料是独立来源。

- 段落有 `id,start,end,world,anchor,narrator`，一份文档由不重叠的连续段落覆盖。anchor 为可选的年份区间 `{first,last}`。
- 引语标记包含 `start,end,speaker,world,anchor`，坐标覆盖引号内全部原文。标记者可从登记的人物 ID 或称谓注明说话人。嵌套引语在没有直接归属标记时不借用外层人物。
- 文稿与证据坐标是 JavaScript 的 UTF-16 单元偏移，左闭右开。可查到原字形。表情或扩展汉字的代理对不可拆开；查找中的整片匹配 Unicode 字素规范化后会还原完整字素，不会把连字或合成字符切一半。
- 词表中人物有 `id,label,years,labels`，每个称谓声明适用年份。谓词有 `id,forms`。系统对匹配影子使用 NFKC 和小写，优先最长的合法词形。相同词形若可指多人，先根据年代排除不可能的候选，余下多位时返回候选。

## 双语对应

登记双语对应时传入 `id,revision,parent,source,target,alignments,appellations,supplements`。source 与 target 分别指向已登记的原文与译稿版本，对应版本沿 parent 紧邻累进，译者的一次更正产生一个新版本。每个对齐句组给出两侧各一到多个坐标段：同一件原话跨两句、一句译文合译两段都放进同一组，组与组在同一侧不得重叠。appellations 把译稿中的称谓段配对到原文称谓段，supplements 标记译者补充在译稿中的位置，补充不得与已对齐译段重叠。工作台不做字面最相似的自动配对，两侧未被对齐覆盖且含文字的范围在 unmatched 中保留原文。

语义检查逐项对比否定、假设、疑问与传闻来源：本句两侧俱在为 `kept`；原句有而本组译文没有、但出现在其他句组译文中为 `moved` 并给出落点句组；任何译句都没有为 `lost`；译文有而任何原句都没有为 `added`，落在已声明补充内的为 `supplement`。发话层级另作检查：原文处于引语或传闻层而译文全稿没有引号、转述或传闻标记为 `flattened`，层级标记只出现在其他句组为 `moved`，译文凭空分出层级为 `added-layer`。称谓配对只呈现原文提及的归属状态：原文身份未定时译名标记 `unverified`，不据译名改定人物。检查结果逐项列清两侧原文范围并附指纹。

译审按句组登记 `accept` 或 `flag`，依据指纹随句组两侧原文、标记与分类变化，与坐标平移无关。译者更正后，只有依据不再匹配的译审作废，其余译审在新展册中继续有效。展册用 `links` 固定对应版本、用 `translationReviews` 固定译审；展册内译稿证据并入原文来源组，不再是独立见证，反证核对也不会把译稿当成另一份材料。译稿只剩一部分时仍可按确切词句检索对应两侧。

## 解释与查找

支持中文引号、直角引号及尖双引号。段内标记只作用于准确匹配的引语。访客来信与情景脚本内部的套引仍按外层文体查阅。未闭合的引号有诊断。第一人称依赖当前话语中的明确信号，第三人称在同一作用域内找最近一组称谓。句中连接词、古文省略和不在词表的表达可能需要补标。数字年、中文年、到至区间和以可信上下文为基准的相对年支持检索。相对年份在当前话语片段独立累进。世界类型、肯定、否定、假设和疑问分开保留。

展册分开固定各稿版本和复核选择。复核 `accept` 接受当前输出，`suppress` 隐藏此条，`resolve` 只能从已识别的歧义人物中确定一位。复核依据包含原文字句、坐标、语境与词表指纹。旧展册不会被后来的文稿或复核覆盖。同人物、同谓词、相交年份内的历史肯定与否定才纳入反证核对，且双方必须来自不同 lineage。它们是待核对的文稿证据。

检索按中文字及相邻双字、拉丁词和词频排序。可以按人物、谓词、语气、话语类型或年份过滤，也可要求完整短语。默认同一来源只返回排名第一的证据和同组数量。按年可以查看各方实际主张和时间不明的证据。版本对照按同文稿、同段落、同一谓词的原文双字交集配对，用于编辑审读。文字改动过多、调换段落或相似词重复时可能需要人工核对配对。

## 接口

- `GET /health`、`GET /registry` 查看服务与词表版本。
- `POST /documents` 保存文稿。 `GET /documents/{id}` 分页列版本，`GET /documents/{id}/{revision}` 查看原文与证据。
- `POST /documents/{id}/{revision}/window` 使用 `start,end` 查看原文窗口。 `GET /documents/{id}/{revision}/audit` 检查段落的引语、时间与人物警告。
- `POST /links` 保存双语对应。 `GET /links/{id}` 分页列版本，`GET /links/{id}/{revision}` 查看对应、语义检查与译审状态。
- `POST /links/{id}/{revision}/search` 用 `phrase` 在对应两侧查找确切词句及其句组。
- `POST /translation-reviews` 按句组依据登记译审。 `GET /editions/{id}/bilingual` 查看展册封存的对应、分歧与译审。
- `POST /reviews` 按原文依据登记复核。 `POST /editions` 传入 `id,documents,reviews,links,translationReviews` 固定展册。
- `POST /bundles` 用 `id,documents,reviews,links,translationReviews,edition` 原子导入。重复使用同一编号与内容返回相同回执。
- `GET /editions/{id}` 查看展册。 `GET /editions/{id}/replay` 复算并校验。 `GET /editions/{id}/conflicts` 查看独立材料中的反证。
- `POST /editions/{id}/search` 检索。 `POST /editions/{id}/concordance` 按源对读。 `GET /editions/{id}/timeline` 按 `person,verb,from,to` 查询。
- `POST /editions/{id}/triage` 复核待办，可选择 `reason,includeAccepted,limit,cursor`。游标绑定封存展册和筛选条件。
- `POST /editions/{id}/packets` 用 `bases` 选择证据，`POST /verify` 校验其中单个证据包。
- `POST /editions/{id}/compare` 传 `after` 比对另一版。 `POST /editions/{id}/quality` 按固定的文稿版本和确切原文触发坐标比较人工标注，区分漏检、额外结果和属性不一致。
