import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { JSDOM } from "jsdom";

const source = await readFile(new URL("../platform/web/study/studyTimers.mjs", import.meta.url), "utf8");
const inlineEditorSource = await readFile(new URL("../platform/web/inlineCellEditor.mjs", import.meta.url), "utf8");
const iconsSource = await readFile(new URL("../platform/web/icons.mjs", import.meta.url), "utf8");
const entityLinksSource = await readFile(new URL("../platform/web/study/studyEntityLinks.mjs", import.meta.url), "utf8");
const taskContractsSource = await readFile(new URL('../platform/web/study/studyTaskContracts.mjs',import.meta.url),'utf8');
const facetsSource = await readFile(new URL('../platform/web/study/studyTaskFacets.mjs',import.meta.url),'utf8');

const controls = {};
for (const [specifier, path] of Object.entries({
  '/platform/web/components/dropdown/index.mjs': 'components/dropdown/index.mjs',
  '/platform/web/components/search-box/index.mjs': 'components/search-box/index.mjs',
  '../choicePopup.mjs': 'components/choicePopup.mjs',
  '../viewportGeometry.mjs': 'viewportGeometry.mjs',
})) controls[specifier] = await readFile(new URL('../platform/web/' + path, import.meta.url), 'utf8');

async function setup() {
  const dom = new JSDOM("<main id='panel'></main>", { url: "http://localhost" });
  let intervalCallback = null;
  let cleared = false;
  dom.window.setInterval = (callback) => { intervalCallback = callback; return 7; };
  dom.window.clearInterval = (id) => { if (id === 7) cleared = true; };
  const context = vm.createContext({ document: dom.window.document, window: dom.window, console });
  const module = new vm.SourceTextModule(source, { context });
  let taskContracts;
  await module.link(async (specifier) => {
    const sources = { ...controls, "/platform/web/inlineCellEditor.mjs": inlineEditorSource, "/platform/web/icons.mjs": iconsSource, "./studyEntityLinks.mjs": entityLinksSource, './studyTaskContracts.mjs': taskContractsSource, './studyTaskFacets.mjs':facetsSource };
    const key = specifier.replace(/\?v=[\w.-]+$/, "");
    assert.ok(sources[key], `Unknown UI dependency: ${specifier}`);
    const dependency=new vm.SourceTextModule(sources[key], { context });
    if(key==='./studyTaskContracts.mjs')taskContracts=dependency;
    return dependency;
  });
  await module.evaluate();
  return { dom, panel: dom.window.document.querySelector("#panel"), timers: module.namespace, contracts:taskContracts.namespace, tick: () => intervalCallback?.(), cleared: () => cleared };
}

test('preparing a task defaults to 25 minutes, does not start, and carries its reference only on explicit start',async()=>{
  const ui=await setup();try{
    const task={id:'task-1',title:'Prepared task',status:'needs_action',duration_min:null,updated_at:'v1'};
    const posts=[];
    const idle={current:null,projects:[],preferences:{planned_seconds:2700},history:[]};
    let receive;
    const transferBus={register:(_id,_declaration,handlers)=>{receive=handlers['workbench.row/ref'];return()=>{receive=null;};}};
    await ui.timers.renderTimerPanel(ui.panel,{kind:'pomodoro',transferBus,api:async path=>path.startsWith('/api/study/tasks')?{items:[task]}:idle,postApi:async(path,body)=>{posts.push(body);return{...idle,current:{id:'session-1',status:'running',task_text:body.task_text,planned_seconds:body.planned_seconds,elapsed_seconds:0}};}});
    const reference={name:'study_schedule_item',row:{id:task.id}};
    await receive(reference);
    assert.equal(ui.panel.querySelector('[aria-label="番茄钟分钟数"]').value,'25');
    assert.equal(ui.panel.querySelector('[aria-label="所做事宜"]').value,'Prepared task');
    assert.equal(posts.length,0);
    ui.panel.querySelector('.study-time-actions button').click();
    for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.equal(posts.length,1);assert.equal(posts[0].planned_seconds,1500);
    assert.deepEqual(Array.from(posts[0].subject_refs),['schedule.item:task-1']);
    await assert.rejects(receive(reference),/已有运行/);
    ui.panel.dispose();assert.equal(receive,null);
  }finally{ui.dom.window.close();}
});

test('shared category changes refresh Pomodoro projects and release the subscription on disposal',async()=>{
  const ui=await setup();try{
    let reads=0;const projects=[];
    await ui.timers.renderTimerPanel(ui.panel,{kind:'pomodoro',api:async()=>{reads++;return{current:null,projects:[...projects],history:[],preferences:{planned_seconds:1500}};},postApi:async()=>{throw Error('No writes expected');}});
    projects.push({id:'shared',name:'Shared category',status:'active',color:'#4f7cac'});
    ui.contracts.notifyTasks(ui.dom.window.document,{source:'tasks:other',op:'category.save'});
    for(let i=0;i<6;i++)await new Promise(resolve=>setImmediate(resolve));
    assert.equal(reads,2);assert.match(ui.panel.textContent,/Shared category/);
    ui.panel.dispose();ui.contracts.notifyTasks(ui.dom.window.document,{source:'tasks:other',op:'category.save'});
    for(let i=0;i<3;i++)await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,2);
  }finally{ui.dom.window.close();}
});

test('archived categories leave the Pomodoro list and idle picker while history and totals remain',async()=>{
 const ui=await setup();try{
  const archived={id:'old',name:'Archived category',status:'active',color:'#663399'};
  const state={current:null,projects:[archived,{id:'live',name:'Active category',status:'active',color:'#336699'}],history:[{id:'history',project_id:'old',project_name:'Archived category',task_text:'Past work',status:'completed',elapsed_seconds:600}],summary:{today:{seconds:600,completed:1},days:[],projects:[{id:'old',seconds:600}]}};
  const posts=[];
  await ui.timers.renderTimerPanel(ui.panel,{kind:'pomodoro',mode:'full',api:async()=>structuredClone(state),postApi:async(_p,b)=>{posts.push(b);return structuredClone(state);}});
  const trigger=ui.panel.querySelector('.study-time-project-picker .study-time-choice-trigger');
  trigger.click();[...ui.dom.window.document.querySelectorAll('[role="option"]')].find(n=>n.textContent==='Archived category').click();
  // A category archived from another task instance refreshes both surfaces.
  archived.status='archived';ui.contracts.notifyTasks(ui.dom.window.document,{source:'tasks:other',op:'category.archive'});
  for(let i=0;i<6;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.doesNotMatch(ui.panel.querySelector('.study-time-project-list').textContent,/Archived category/);
  assert.match(ui.panel.querySelector('.study-time-project-list').textContent,/Active category/);
  assert.match(ui.panel.querySelector('.study-time-history').textContent,/Archived category/);
  assert.match(ui.panel.querySelector('.study-time-summary').textContent,/10:00/);
  trigger.click();assert.doesNotMatch(ui.dom.window.document.querySelector('[role="listbox"]').textContent,/Archived category/);
  assert.equal(trigger.textContent,'未分类');
  state.current={id:'running',status:'paused',planned_seconds:1500,elapsed_seconds:30,project_id:'old'};
  ui.contracts.notifyTasks(ui.dom.window.document,{source:'tasks:other',op:'category.archive'});
  for(let i=0;i<6;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(trigger.textContent,'Archived category');
  assert.doesNotMatch(ui.panel.querySelector('.study-time-project-list').textContent,/Archived category/);
  assert.equal(posts.length,0);ui.panel.dispose();
 }finally{ui.dom.window.close();}
});

test("stopwatch panel uses lap pause resume and reset controls without task fields", async () => {
  const ui = await setup();
  try {
    let current = null;
    const actions = [];
    let laps = [];
    const state = () => ({ current, laps });
    const postApi = async (_path, payload) => {
      actions.push(payload.action);
      if (payload.action === "start") current = { status: "running", elapsed_seconds: 0, last_resumed_at: new Date().toISOString() };
      if (payload.action === "lap") laps = [{ lap_number: 1, split_seconds: 4, total_seconds: 4 }];
      if (payload.action === "pause") current = { ...current, status: "paused", elapsed_seconds: 4, last_resumed_at: null };
      if (payload.action === "resume") current = { ...current, status: "running", last_resumed_at: new Date().toISOString() };
      if (payload.action === "reset") { current = null; laps = []; }
      return state();
    };
    await ui.timers.renderTimerPanel(ui.panel, { api: async () => state(), postApi, kind: "stopwatch" });
    assert.equal(ui.panel.querySelector("input"), null);
    assert.equal(ui.panel.querySelector("select"), null);
    ui.panel.querySelector(".study-stopwatch-primary").click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ui.panel.querySelector(".study-stopwatch-state").textContent, "计时中");
    ui.panel.querySelector(".study-stopwatch-secondary").click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(ui.panel.querySelector(".study-stopwatch-laps").textContent, /#1/);
    assert.equal(ui.panel.firstElementChild.className, "study-stopwatch-face");
    assert.match(ui.panel.querySelector(".study-stopwatch-laps article").getAttribute("aria-label"), /本次 00:04，累计 00:04/);
    ui.panel.querySelector(".study-stopwatch-primary").click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(ui.panel.querySelector(".study-stopwatch-primary").textContent, "继续");
    assert.equal(ui.panel.querySelector(".study-stopwatch-secondary").textContent, "重置");
    ui.panel.querySelector(".study-stopwatch-secondary").click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(actions, ["start", "lap", "pause"], "the first reset tap only asks for confirmation");
    assert.equal(ui.panel.querySelector(".study-stopwatch-secondary").textContent, "确认重置");
    ui.panel.querySelector(".study-stopwatch-secondary").click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(actions, ["start", "lap", "pause", "reset"]);
    assert.equal(ui.panel.querySelector(".study-stopwatch-clock").textContent, "00:00");
    ui.tick();
    ui.panel.dispose();
    assert.equal(ui.cleared(), true);
  } finally { ui.dom.window.close(); }
});

test("pomodoro panel allows an empty task and sends the selected duration", async () => {
  const ui = await setup();
  try {
    const requests = [];
    await ui.timers.renderTimerPanel(ui.panel, {
      api: async () => ({ current: null, history: [], preferences: { planned_seconds: 1800 } }),
      postApi: async (_path, payload) => { requests.push(payload); return { current: { status: "running", task_text: "番茄钟 · 09-30 17:20", elapsed_seconds: 0, planned_seconds: payload.planned_seconds, last_resumed_at: new Date().toISOString() }, history: [], projects: [] }; },
      kind: "pomodoro",
    });
    const duration = ui.panel.querySelector(".study-time-clock");
    assert.equal(duration.value, "30");
    assert.equal(ui.panel.querySelectorAll('[aria-label="番茄钟分钟数"]').length, 1);
    ui.panel.querySelector(".primary").click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests[0].planned_seconds, 1800);
    assert.equal(requests[0].task_text, "");
    assert.equal(ui.panel.querySelector(".study-time-actions .primary").hidden, true);
    ui.panel.dispose();
  } finally { ui.dom.window.close(); }
});

test("timer project picker is custom and preserves the selected project in start requests", async () => {
  const ui = await setup();
  try {
    const requests = [];
    const state = { current: null, projects: [{ id: "project_1", name: "论文", status: "active" }], history: [], preferences: { planned_seconds: 1500 } };
    await ui.timers.renderTimerPanel(ui.panel, {
      api: async () => state,
      postApi: async (_path, body) => { requests.push(body); return { ...state, current: { status: "running", task_text: body.task_text, project_id: body.project_id, elapsed_seconds: 0, planned_seconds: body.planned_seconds } }; },
      kind: "pomodoro",
    });
    assert.equal(ui.panel.querySelector(".study-time-project-picker select"), null);
    const picker = ui.panel.querySelector(".study-time-project-picker");
    const trigger = picker.querySelector(".study-time-choice-trigger");
    assert.equal(trigger.textContent, "未分类");
    trigger.click();
    const menu = ui.dom.window.document.querySelector(".study-time-choice-menu:not([hidden])");
    assert.equal(menu.parentElement, ui.dom.window.document.body);
    assert.equal(menu.querySelectorAll('[role="option"]').length, 2);
    [...menu.querySelectorAll('[role="option"]')].find((item) => item.textContent === "论文").click();
    assert.equal(picker.value, "project_1");
    assert.equal(trigger.textContent, "论文");
    trigger.dispatchEvent(new ui.dom.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    assert.equal(ui.dom.window.document.activeElement.textContent, "论文");
    menu.dispatchEvent(new ui.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(ui.dom.window.document.activeElement, trigger);
    assert.equal(menu.hidden, true);
    ui.panel.querySelector(".study-time-actions .primary").click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests[0].project_id, "project_1");
    ui.panel.dispose();
    assert.equal(menu.isConnected, false);
  } finally { ui.dom.window.close(); }
});

test("running timer continues from the server snapshot without double counting", async () => {
  const ui = await setup();
  try {
    const oldResume = new Date(Date.now() - 45_000).toISOString();
    await ui.timers.renderTimerPanel(ui.panel, {
      api: async () => ({ current: { status: "running", task_text: "实时计时", elapsed_seconds: 10, last_resumed_at: oldResume }, history: [], projects: [] }),
      postApi: async () => ({}),
      kind: "stopwatch",
    });
    assert.equal(ui.panel.querySelector(".study-stopwatch-clock").textContent, "00:10");
    ui.tick();
    assert.match(ui.panel.querySelector(".study-stopwatch-clock").textContent, /^00:1[01]$/);
    ui.panel.dispose();
  } finally { ui.dom.window.close(); }
});

test("full timer presentation renders statistics projects and history", async () => {
  const ui = await setup();
  try {
    const requests = [];
    const payload = {
      current: null,
      projects: [{ id: "project_1", name: "考试复习", color: "#336699", status: "active" }],
      summary: { today: { seconds: 3600, completed: 2, abandoned: 1 }, days: [{ day: "2026-09-30", seconds: 3600 }], projects: [{ id: "project_1", name: "考试复习", color: "#336699", seconds: 3600 }], charts: { days: [{ day: "2026-09-30", seconds: 3600 }], todayHours: [{ label: "10:00", seconds: 1800 }], todayProjects: [], weekProjects: [] } },
      history: [{ id: "time_1", task_text: "复习需求工程", note_text: "", project_id: "project_1", project_name: "考试复习", status: "completed", elapsed_seconds: 1800, started_at: "2026-09-30T10:00:00+08:00" }],
    };
    await ui.timers.renderTimerPanel(ui.panel, { api: async () => payload, postApi: async (path, body) => { requests.push([path, body]); return payload; }, kind: "pomodoro", mode: "full" });
    assert.match(ui.panel.querySelector(".study-time-summary").textContent, /今日专注.*01:00:00/);
    assert.match(ui.panel.querySelector(".study-time-project-list").textContent, /考试复习.*01:00:00/);
    const historyRow = ui.panel.querySelector(".study-time-history-row");
    assert.equal(historyRow.children[0].textContent, "复习需求工程");
    assert.equal(historyRow.children[1].textContent, "考试复习");
    assert.equal(ui.panel.querySelector(".study-time-history-table-wrap") != null, true);
    assert.match(ui.panel.querySelector(".study-time-bar-value").textContent, /01:00:00/);
    const chartTrigger = ui.panel.querySelector('[aria-label="选择统计图表"]');
    assert.equal(chartTrigger.textContent, "最近七日总时长");
    chartTrigger.click();
    assert.equal(ui.panel.querySelectorAll('.study-time-chart-menu [role="menuitemradio"]').length, 4);
    [...ui.panel.querySelectorAll('.study-time-chart-menu button')].find((button) => button.textContent === "今日时间分布").click();
    assert.equal(ui.panel.querySelector('[aria-label="选择统计图表"]').textContent, "今日时间分布");
    assert.match(ui.panel.querySelector(".study-time-bar-value").textContent, /30:00/);
    ui.panel.querySelector('[aria-label="新增类别"]').click();
    const form = ui.dom.window.document.querySelector(".study-dictionary-editor form");
    form.querySelector("input").value = "论文写作";
    form.dispatchEvent(new ui.dom.window.Event("submit", { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests[0][0], "/api/study/time/project");
    assert.equal(requests[0][1].name, "论文写作");
    historyRow.children[0].click();
    const taskEditor = historyRow.children[0].querySelector("input");
    taskEditor.value = "复习架构演化";
    taskEditor.dispatchEvent(new ui.dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests[1][1].action, "update");
    assert.equal(requests[1][1].task_text, "复习架构演化");
    assert.equal(requests[1][1].project_id, "project_1");
    assert.equal(requests[1][1].note_text, "");
    ui.panel.dispose();
  } finally { ui.dom.window.close(); }
});

test("timer shape changes preserve unsaved duration and task without requesting data", async () => {
  const ui=await setup();
  try {
    let reads=0;
    await ui.timers.renderTimerPanel(ui.panel,{kind:'pomodoro',mode:'compact',api:async()=>{reads++;return {current:null,projects:[],history:[],summary:{today:{},days:[],projects:[]}};},postApi:async()=>{throw Error('No writes expected');}});
    const task=ui.panel.querySelector('[aria-label="所做事宜"]'),clock=ui.panel.querySelector('[aria-label="番茄钟分钟数"]');
    task.value='unsaved task';clock.value='42';
    for(const presentationMode of ['full','phone','compact','full'])ui.panel.updatePresentation({presentationMode});
    assert.equal(ui.panel.querySelector('[aria-label="所做事宜"]'),task);assert.equal(task.value,'unsaved task');assert.equal(clock.value,'42');
    assert.equal(reads,1);assert.ok(ui.panel.querySelector('.study-time-dashboard'));
    ui.panel.dispose();
  } finally {ui.dom.window.close();}
});

test("pomodoro history edits projects and notes inline with cancel and rollback", async () => {
  const ui = await setup();
  try {
    const requests = [];
    let failNext = false;
    const payload = {
      current: null,
      projects: [{ id: "project_1", name: "考试复习", color: "#336699", status: "active" }, { id: "project_2", name: "论文", color: "#663399", status: "active" }],
      summary: { today: {}, days: [], projects: [], charts: { days: [] } },
      history: [{ id: "time_1", task_text: "复习需求工程", note_text: "旧备注", project_id: "project_1", project_name: "考试复习", status: "completed", elapsed_seconds: 1800, started_at: "2026-09-30T10:00:00+08:00" }],
    };
    await ui.timers.renderTimerPanel(ui.panel, {
      api: async () => payload,
      postApi: async (_path, body) => { requests.push(body); if (failNext) throw new Error("保存失败"); return payload; },
      kind: "pomodoro", mode: "full",
    });
    let row = ui.panel.querySelector(".study-time-history-row");
    row.children[1].click();
    const projectEditor = row.children[1].querySelector("select");
    assert.equal(projectEditor.value, "project_1");
    projectEditor.value = "project_2";
    projectEditor.dispatchEvent(new ui.dom.window.Event("blur"));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests[0].action, "update");
    assert.equal(requests[0].kind, "pomodoro");
    assert.equal(requests[0].id, "time_1");
    assert.equal(requests[0].task_text, "复习需求工程");
    assert.equal(requests[0].project_id, "project_2");
    assert.equal(requests[0].note_text, "旧备注");

    row = ui.panel.querySelector(".study-time-history-row");
    row.children[2].click();
    let noteEditor = row.children[2].querySelector("textarea");
    noteEditor.value = "不应保存";
    noteEditor.dispatchEvent(new ui.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(row.children[2].textContent, "旧备注");
    assert.equal(requests.length, 1);

    failNext = true;
    row.children[2].click();
    noteEditor = row.children[2].querySelector("textarea");
    noteEditor.value = "失败备注";
    noteEditor.dispatchEvent(new ui.dom.window.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(row.children[2].textContent, "旧备注");
    assert.match(ui.panel.querySelector(".study-time-message").textContent, /保存失败/);
    ui.panel.dispose();
  } finally { ui.dom.window.close(); }
});

test("pomodoro shows session subjects, names them, marks stale targets and asks the mind map to locate", async () => {
  const ui = await setup();
  try {
    const reads = [];
    const payload = {
      current: { id: "time_9", status: "running", task_text: "Root", subject_refs: ["tree.node:cfg/n1"], elapsed_seconds: 0, planned_seconds: 1500, last_resumed_at: new Date().toISOString() },
      projects: [], summary: { today: {}, days: [], projects: [], charts: { days: [] } },
      history: [{ id: "time_1", task_text: "复习递归", note_text: "", project_id: null, project_name: "", status: "completed", elapsed_seconds: 1500, started_at: "2026-11-25T09:00:00+08:00", subject_refs: ["tree.node:cfg/n2", "knowledge.card:card:c1", "knowledge.node:node:gone"] },
        { id: "time_2", task_text: "没有关联", note_text: "", project_id: null, status: "abandoned", elapsed_seconds: 60, started_at: "2026-11-25T08:00:00+08:00" }],
    };
    const api = async (url) => {
      reads.push(url);
      if (url === "/api/study/card/c1") return { card: { front: "递归定义" } };
      if (url === "/api/study/node/gone") throw Object.assign(new Error("Unknown node: gone"), { status: 400 });
      return payload;
    };
    await ui.timers.renderTimerPanel(ui.panel, { api, postApi: async () => payload, kind: "pomodoro", mode: "full" });
    for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve));
    const current = ui.panel.querySelector(".study-time-controller .study-time-subjects");
    assert.equal(current.hidden, false);
    const chip = current.querySelector('button.study-time-subject[data-ref="tree.node:cfg/n1"]');
    assert.match(chip.textContent, /^导图节点 n1$/, "unknown tree titles fall back to a short reference");
    const rows = [...ui.panel.querySelectorAll(".study-time-history-table tbody tr")].map((row) => row.className);
    assert.deepEqual(rows, ["study-time-history-row", "study-time-history-subjects", "study-time-history-row"], "only sessions with subjects get a subject row");
    const history = ui.panel.querySelector(".study-time-history-subjects");
    assert.equal(history.querySelector('[data-ref="knowledge.card:card:c1"]').textContent, "卡片：递归定义");
    const stale = history.querySelector('[data-ref="knowledge.node:node:gone"]');
    assert.equal(stale.textContent, "知识点 gone（已失效）");
    assert.ok(stale.classList.contains("is-stale"));
    assert.equal(stale.tagName, "SPAN");
    assert.equal(ui.panel.querySelector(".study-time-history-row").children[0].textContent, "复习递归", "the editable task cell is unchanged");

    const located = [];
    const claim = (event) => { located.push(event.detail.ref); event.detail.handled = true; };
    ui.dom.window.document.addEventListener("study:entity-locate", claim);
    chip.click();
    assert.deepEqual(located, ["tree.node:cfg/n1"]);
    ui.dom.window.document.removeEventListener("study:entity-locate", claim);
    ui.panel.querySelector('.study-time-controller .study-time-subjects button').click();
    assert.match(ui.panel.querySelector(".study-time-message").textContent, /请先在其他窗格打开思维导图/);

    const before = reads.filter((url) => url === "/api/study/time?kind=pomodoro").length;
    ui.dom.window.document.dispatchEvent(new ui.dom.window.CustomEvent("study:time-changed", { detail: { kind: "pomodoro" } }));
    ui.dom.window.document.dispatchEvent(new ui.dom.window.CustomEvent("study:time-changed", { detail: { kind: "stopwatch" } }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads.filter((url) => url === "/api/study/time?kind=pomodoro").length, before + 1, "a timer started elsewhere refreshes this panel once");
    assert.equal(reads.filter((url) => url.startsWith("/api/study/card/") || url.startsWith("/api/study/node/")).length, 2, "titles are looked up once");
    ui.panel.dispose();
    ui.dom.window.document.dispatchEvent(new ui.dom.window.CustomEvent("study:time-changed", { detail: { kind: "pomodoro" } }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads.filter((url) => url === "/api/study/time?kind=pomodoro").length, before + 1, "a disposed panel stops listening");
  } finally { ui.dom.window.close(); }
});

const settle = () => new Promise((resolve) => setImmediate(resolve));
function fakeTimeouts(window) {
  const pending = new Map(); let next = 100;
  window.setTimeout = (callback, delay) => { pending.set(++next, { callback, delay }); return next; };
  window.clearTimeout = (id) => { pending.delete(id); };
  return { pending, run: () => { const items = [...pending.values()]; pending.clear(); for (const item of items) item.callback(); } };
}
const sampleLaps = [
  { lap_number: 5, split_seconds: 10, total_seconds: 55 },
  { lap_number: 4, split_seconds: 8, total_seconds: 45 },
  { lap_number: 3, split_seconds: 20, total_seconds: 37 },
  { lap_number: 2, split_seconds: 5, total_seconds: 17 },
  { lap_number: 1, split_seconds: 12, total_seconds: 12 },
];


test("mini stopwatch shows a visible lap message and a lap count badge", async () => {
  const ui = await setup();
  try {
    const timeouts = fakeTimeouts(ui.dom.window);
    let laps = [{ lap_number: 1, split_seconds: 5, total_seconds: 5 }];
    const current = { status: "running", elapsed_seconds: 12, last_resumed_at: new Date().toISOString() };
    await ui.timers.renderTimerPanel(ui.panel, {
      api: async () => ({ current, laps }),
      postApi: async (_path, body) => { assert.equal(body.action, "lap"); laps = [{ lap_number: 2, split_seconds: 7, total_seconds: 12 }, ...laps]; return { current, laps }; },
      kind: "stopwatch", mode: "mini",
    });
    assert.equal(ui.panel.dataset.stopwatchTier, "mini");
    assert.ok(ui.panel.classList.contains("study-stopwatch-mini"));
    const badge = ui.panel.querySelector(".study-stopwatch-badge"), flash = ui.panel.querySelector(".study-stopwatch-flash");
    assert.equal(badge.hidden, false); assert.equal(badge.textContent, "1");
    assert.equal(flash.hidden, true);
    assert.equal(ui.panel.querySelector(".study-stopwatch-laps").hidden, true, "mini has no room for a lap list");
    assert.equal(ui.panel.querySelectorAll(".study-stopwatch-actions button").length, 2);
    ui.panel.querySelector(".study-stopwatch-secondary").click();
    await settle();
    assert.equal(flash.hidden, false);
    assert.equal(flash.textContent, "第 2 次 00:07");
    assert.equal(flash.getAttribute("role"), "status");
    assert.equal(badge.textContent, "2");
    assert.equal(badge.getAttribute("aria-label"), "已计次 2 次");
    assert.ok([...timeouts.pending.values()].some((item) => item.delay > 1000), "the lap message disappears by itself");
    timeouts.run();
    assert.equal(flash.hidden, true);
    assert.equal(badge.textContent, "2", "the badge stays");
    ui.panel.dispose();
  } finally { ui.dom.window.close(); }
});

test("stopwatch tiers render recent laps, a ranked lap list and wide statistics", async () => {
  const ui = await setup();
  try {
    let reads = 0;
    await ui.timers.renderTimerPanel(ui.panel, {
      api: async () => { reads++; return { current: { status: "paused", elapsed_seconds: 60, last_resumed_at: null }, laps: sampleLaps }; },
      postApi: async () => { throw Error("No writes expected"); },
      kind: "stopwatch", mode: "compact",
    });
    const rows = () => [...ui.panel.querySelectorAll(".study-stopwatch-laps article")];
    assert.deepEqual(rows().map((row) => row.dataset.lap), ["5", "4", "3"], "compact keeps the latest three laps");
    assert.equal(ui.panel.querySelector(".study-stopwatch-laps-head"), null);
    assert.equal(ui.panel.querySelector(".study-stopwatch-badge").textContent, "5");
    assert.equal(ui.panel.querySelector(".study-stopwatch-stats").hidden, true);

    ui.panel.updatePresentation({ presentationMode: "standard" });
    assert.deepEqual(rows().map((row) => row.dataset.lap), ["5", "4", "3", "2", "1"], "standard lists every lap, newest first");
    assert.match(ui.panel.querySelector(".study-stopwatch-laps-head").textContent, /计次.*单圈.*累计/);
    const fastest = ui.panel.querySelector(".study-stopwatch-lap.is-fastest"), slowest = ui.panel.querySelector(".study-stopwatch-lap.is-slowest");
    assert.equal(fastest.dataset.lap, "2"); assert.equal(fastest.querySelector("em").textContent, "最快");
    assert.equal(slowest.dataset.lap, "3"); assert.equal(slowest.querySelector("em").textContent, "最慢");
    assert.equal(ui.panel.querySelectorAll(".study-stopwatch-lap.is-fastest,.study-stopwatch-lap.is-slowest").length, 2);
    assert.match(fastest.getAttribute("aria-label"), /本次 00:05，累计 00:17，最快/);
    assert.equal(ui.panel.querySelector(".study-stopwatch-stats").hidden, true);

    ui.panel.updatePresentation({ presentationMode: "wide" });
    const stats = ui.panel.querySelector(".study-stopwatch-stats");
    assert.equal(stats.hidden, false);
    const stat = (key) => stats.querySelector(`.is-${key} strong`).textContent;
    assert.equal(stat("count"), "5"); assert.equal(stat("average"), "00:11");
    assert.equal(stat("fastest"), "00:05"); assert.equal(stat("slowest"), "00:20");
    assert.equal(stat("current"), "00:05", "the running lap is total minus the last lap");
    assert.equal(rows().length, 5);
    assert.equal(reads, 1, "tier changes reuse the loaded payload");

    assert.equal(ui.timers.stopwatchLapStats([{ split_seconds: 4 }, { split_seconds: 4 }]).ranked, false, "equal laps are not ranked");
    assert.equal(ui.timers.stopwatchLapStats([{ split_seconds: 4 }]).ranked, false, "a single lap is not ranked");
    ui.panel.dispose();
  } finally { ui.dom.window.close(); }
});

test("a running stopwatch keeps running and keeps its lap feedback across tier changes", async () => {
  const ui = await setup();
  try {
    fakeTimeouts(ui.dom.window);
    let reads = 0; const actions = [];
    let laps = [];
    const current = { status: "running", elapsed_seconds: 30, last_resumed_at: new Date().toISOString() };
    await ui.timers.renderTimerPanel(ui.panel, {
      api: async () => { reads++; return { current, laps }; },
      postApi: async (_path, body) => { actions.push(body.action); laps = [{ lap_number: 1, split_seconds: 30, total_seconds: 30 }]; return { current, laps }; },
      kind: "stopwatch", mode: "mini",
    });
    const clock = ui.panel.querySelector(".study-stopwatch-clock");
    ui.panel.querySelector(".study-stopwatch-secondary").click();
    await settle();
    for (const presentationMode of ["compact", "standard", "wide", "mini", "standard"]) {
      ui.panel.updatePresentation({ presentationMode });
      assert.equal(ui.panel.dataset.stopwatchTier, presentationMode);
      assert.equal([...ui.panel.classList].filter((name) => /^study-stopwatch-(mini|compact|standard|wide)$/.test(name)).length, 1);
    }
    assert.equal(ui.panel.querySelector(".study-stopwatch-clock"), clock, "the clock element is retained");
    ui.tick();
    assert.match(clock.textContent, /^00:3\d$/);
    assert.equal(ui.panel.querySelector(".study-stopwatch-primary").textContent, "暂停");
    assert.equal(ui.panel.querySelector(".study-stopwatch-state").textContent, "计时中");
    assert.ok(ui.panel.querySelector('.study-stopwatch-lap[data-lap="1"]').classList.contains("is-new"), "the fresh lap stays highlighted after a tier change");
    assert.equal(ui.cleared(), false, "the tick keeps running");
    assert.deepEqual(actions, ["lap"]); assert.equal(reads, 1);
    ui.panel.dispose();
    assert.equal(ui.cleared(), true);
  } finally { ui.dom.window.close(); }
});

test("stopwatch reset needs a second tap that expires", async () => {
  const ui = await setup();
  try {
    const timeouts = fakeTimeouts(ui.dom.window);
    const actions = [];
    const paused = { current: { status: "paused", elapsed_seconds: 20, last_resumed_at: null }, laps: [] };
    await ui.timers.renderTimerPanel(ui.panel, { api: async () => paused, postApi: async (_path, body) => { actions.push(body.action); return paused; }, kind: "stopwatch", mode: "mini" });
    const secondary = ui.panel.querySelector(".study-stopwatch-secondary");
    secondary.click();
    assert.equal(secondary.textContent, "确认重置");
    assert.ok(secondary.classList.contains("is-confirming"));
    timeouts.run();
    assert.equal(secondary.textContent, "重置");
    assert.equal(secondary.classList.contains("is-confirming"), false);
    secondary.click();
    ui.panel.querySelector(".study-stopwatch-primary").click();
    await settle();
    assert.equal(secondary.textContent, "重置", "another action cancels the pending reset");
    assert.deepEqual(actions, ["resume"]);
    ui.panel.dispose();
  } finally { ui.dom.window.close(); }
});
