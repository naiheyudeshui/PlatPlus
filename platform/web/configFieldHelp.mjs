export const configFieldHelp = {
  name: ["方案名称", "给这份数据方案起一个容易辨认的名字。不同方案可以绑定不同的数据，保存方案不会开始复习。", "Plan name", "Give this plan a recognizable name. Saving a plan never starts a review."],
  source: ["资料数据", "当前表保存实际内容，字段对应告诉插件哪列是编号、上级、标题和正文。选表设置与 SQL 使用同一份查询草稿；复杂 SQL 会完整保留。新建或复制资料才创建独立表。", "Collection data", "The current table stores the content. Map its columns to IDs, parents, titles and content. Table settings and SQL share one query draft; complex SQL is preserved. New or copied collections receive independent tables."],
  mapping: ["字段映射", "告诉插件每一列代表什么。树图需要节点 ID、父节点 ID、标题；复习需要卡片 ID、问题、答案。不同角色必须使用不同的列。先校验，再保存。", "Field mapping", "Map source columns to the roles required by this plugin. IDs must be stable and unique. Validate the full bounded result before saving."],
  rows: ["自己的数据", "每行是一张卡片或一个树节点。ID 必须唯一；树的父节点 ID 留空表示根节点。删除行只有点击保存才生效，仅修改这份方案自己创建的数据。", "Your data", "Each row is a card or tree node. IDs must be unique; an empty parent ID means a root. Row removals take effect only when saved, and only affect this owned collection."],
  "node-id": ["节点编号", "选择表中能唯一认出每个节点的那一列，例如 id。这里选择列名，不需要手填每个节点的编号；新建节点会自动生成编号。", "Node ID", "Select the source column that uniquely identifies each node, such as id. Choose a column here rather than entering individual IDs. New nodes receive generated IDs."],
  "parent-id": ["上级编号", "选择记录上级节点编号的那一列，例如 parent_id。该列为空的记录就是根节点；没有层级关系时选择“没有上级，全部平铺”。", "Parent ID", "Select the column containing each node's parent ID, such as parent_id. An empty value means a root. Choose the flat option when there is no hierarchy."],
  "starting-node": ["起始节点", "选择一个节点，只显示它和所有下级。它在这张图里显示为根，但数据库中的真实上级不变；编辑标题和正文仍写回原知识。点击全部节点取消此范围。", "Starting node", "Show this node and all descendants. It appears as the root without changing its stored parent. Content edits still update the original record. Choose all nodes to remove this scope."],
  title: ["节点标题", "树图上显示的名称，不能为空。详细说明放在正文中，标题不需要写 SQL 或 Markdown 代码。", "Node title", "The nonempty label shown in the tree. Put longer explanations in the content field."],
  "card-id": ["卡片 ID", "用于识别卡片和关联到期时间，必须唯一。编辑已有内容时保留原 ID，避免把同一张卡片当成新卡。", "Card ID", "A unique stable key used to associate the card with its due time. Preserve it when editing existing content."],
  question: ["问题", "复习时首先展示的内容。写成能独立理解的问题；不能为空。支持普通文本和 Markdown。", "Question", "The nonempty prompt shown before revealing the answer. Plain text and Markdown are supported."],
  answer: ["答案或正文", "复习中显示答案时展示，树图中作为节点正文展示。可使用段落、列表或 Markdown；这里只保存文本，不执行代码。", "Answer or content", "Text shown as the answer or tree details. Markdown is allowed; stored text is never executed as code."],
  intervals: ["独立复习间隔", "新建的复习表使用自己的到期时间。四个数字对应“不记得、困难、良好、简单”，单位为天，例如 1、3、7、14。只有实际评分才更新到期时间，保存编辑会保留已有到期时间。", "Review intervals", "Four positive day intervals correspond to Again, Hard, Good and Easy. Only a real rating updates the due time; editing content preserves existing due times."],
  sql: ["SQL 取数与字段对应", "SQL 决定显示哪些资料、哪列作为标题和正文。可以编辑预览或树图中的原知识，点击保存才写回；查询框本身不执行直接改库语句。章节起点只控制显示范围，汇总或计算字段需单独判断能否写回。", "SQL selection and mapping", "SQL selects records and maps their columns. Edit verified original content in the preview or tree, then save through the shared write service. This query box does not execute direct database changes. A starting node only scopes the view; calculated fields require separate writeback verification."],
  parameters: ["默认参数", "SQL 中 :名称 对应这里的同名参数，例如 {\"node_id\": null}。这是一个 JSON 对象；不需要参数时保持 {}。可视化绑定会自动处理，无需手写。", "Default parameters", "JSON values for named SQL parameters, such as {\"node_id\": null}. Use {} when no parameters are required."],
  settings: ["高级模块设置", "树的字段映射、详情模块和复习调度等配置。可视化模式会自动生成相应部分。仅在知道字段含义时手动修改；帮助与预览不会写入数据。", "Advanced settings", "Tree mappings, detail modules and scheduling options. Visual modes generate these settings for you. Help and preview never write data."],
  preview: ["校验与预览", "检查字段是否匹配、ID 是否重复，以及树关系是否有环或缺失父节点。结果过多时拒绝把不完整数据当成校验成功。预览不建表、不保存、不评分。", "Validate and preview", "Check compatibility, identifiers and tree relationships. Incomplete validation is never reported as success. Preview creates no table, plan or rating."],
  save: ["保存资料", "保存当前表、字段对应和筛选。预览里修改过的标题与正文也会一起写回原资料，保留原编号和学习历史；只读来源不能改内容。若原资料已被别人修改，会保留草稿并提示重新检查。", "Save material", "Save the source, mapping and filters together with explicitly edited preview content. Original IDs and learning history are preserved. Read-only sources cannot be edited. Concurrent changes are rejected while retaining the draft."],
  "manage-edit": ["编辑已有资料", "编辑选中的这一份资料。更改查询或字段对应只改变如何取数；在预览里明确修改内容并保存，才会写回原表。", "Edit existing material", "Edit the selected material. Query and mapping changes control how data is read. Explicitly edited preview content is written back only when saved."],
  "manage-add": ["新建资料", "填写一个资料名称，自动创建独立数据表和同名根节点。之后可以在树图中添加内容，也可以打开编辑页绑定其他表。", "New material", "Enter one name to create an independent table and a same-named root. Then add content in the tree or edit the source mapping."],
};

export function explainConfigField(element, action, text) {
  element.dataset.helpAction = action;
  const definition = configFieldHelp[action] || configFieldHelp.mapping;
  const button = element.ownerDocument.createElement("button");
  button.type = "button"; button.className = "wb-field-help"; button.textContent = "?";
  button.setAttribute("aria-label", `${definition[0]}的帮助`); button.title = text || definition[1];
  button.addEventListener("click", event => {
    event.preventDefault(); event.stopPropagation();
    const english = element.ownerDocument.documentElement.dataset.language === "en";
    element.ownerDocument.dispatchEvent(new element.ownerDocument.defaultView.CustomEvent("workbench:help", { detail: { title: definition[english ? 2 : 0], body: text || definition[english ? 3 : 1] } }));
  });
  return button;
}
