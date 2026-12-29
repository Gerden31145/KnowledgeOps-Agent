import {
  COMPACT_COURSE_VERSIONS,
  parseCourseRequest,
  type CourseGenerationRequest,
} from '../../src/course-generation/course-generation.js'
import { q11Inputs } from './m12-course-evaluation.js'

// 每行冻结一个目标、起点和可检验的结果。留出组不进入第一轮。
type Task = [string, string, string, string, string]
const extra: Task[] = [
  [
    'flex',
    '修复商品卡片溢出',
    '会写 flex 布局',
    '标题单行省略',
    '在 320px 的 flex 卡片中放入超长无空格标题，保留右侧 80px 按钮宽度，验证省略号与无横向滚动。',
  ],
  [
    'keys',
    '维护 Vue 动态表单',
    '会用 v-for 和 ref',
    '列表项身份',
    '三行联系人各有子组件本地草稿，删除首行后验证草稿仍跟随联系人，对比索引和稳定键。',
  ],
  [
    'union',
    '设计加载状态',
    '能读懂 TypeScript 联合类型',
    '可辨识联合',
    '给空闲、请求中、成功和失败定义互斥状态，新增取消状态时让旧渲染函数在编译期暴露遗漏。',
  ],
  [
    'focus',
    '完善弹窗键盘操作',
    '会写原生表单',
    '对话框焦点',
    '用原生 dialog 演示打开、Tab 移动、Escape 关闭及恢复触发按钮焦点，区分 show 和 showModal。',
  ],
  [
    'cache',
    '降低商品详情流量',
    '理解 HTTP 请求和状态码',
    '条件请求',
    '模拟带 ETag 和 no-cache 的商品详情，比较未修改和已修改时的请求头、响应码及浏览器使用的正文。',
  ],
  [
    'history',
    '实现列表筛选导航',
    '会读写 URL 查询参数',
    '浏览历史',
    '从第 1 页切到第 2 页，再替换当前排序，演示后退与前进如何恢复视图，避免 popstate 回调新增历史。',
  ],
  [
    'closure',
    '理解延迟回调',
    '会写 for 循环和定时器',
    '循环绑定',
    '让三个定时器读取 var 索引，再换成 let 并预测日志。解释共享绑定与每轮独立绑定。',
  ],
  [
    'cleanup',
    '管理 Vue 组件资源',
    '了解 Vue 挂载和卸载',
    '事件监听清理',
    '反复挂载卸载窗口尺寸组件，演示匿名回调清理失败，用可验证的计数证明修复后一次 resize 只响应一次。',
  ],
  [
    'react',
    '理解 React 批量更新',
    '熟悉函数组件和 useState',
    '状态快照',
    '从 0 开始分别在一次点击里连续调用三次直接更新和三次函数式递增，对比最终数字与回调内日志。',
  ],
  [
    'decimal',
    '展示购物车金额',
    '会用 JavaScript 数值运算',
    '金额计算',
    '比较 0.1 元加 0.2 元与整数分求和，区分计算与展示，限定输入为整数分且总额在安全整数范围内。',
  ],
  [
    'delegate',
    '维护动态任务列表',
    '能使用 DOM 事件',
    '事件委托',
    '动态添加删除按钮，点击按钮内的图标也应只删除对应行，点击列表空白处无效果。解释 target 和 currentTarget。',
  ],
  [
    'grid',
    '设计响应式相册',
    '会写基础 CSS Grid',
    '自适应列',
    '给只有两张图片的 900px 容器设置最小列宽 200px、间距 20px，对比 auto-fill 和 auto-fit 的列宽与空轨道。',
  ],
  [
    'unicode',
    '实现昵称字数提示',
    '了解字符串和数组',
    '字素簇计数',
    '对比 A、家庭组合表情和带组合音标的 e 的 UTF-16 长度、码点数和可见字素数，演示按字素截取。',
  ],
  [
    'sort',
    '维护商品排序',
    '会用数组方法',
    '稳定排序',
    '两个同价商品需要维持原顺序，价格按数字从小到大。用 2、10、2 作为输入验证结果和原数组不变。',
  ],
]
const heldOut: Task[] = [
  [
    'timer',
    '实现倒计时',
    '了解定时器',
    '时间漂移',
    '模拟回调延迟三秒，比较固定减一与根据截止时间计算剩余时间，结束后显示零。',
  ],
  [
    'emit',
    '设计 Vue 输入组件',
    '会用 props',
    '双向绑定',
    '自定义子组件支持 v-model，演示父级重置输入和子级输入同步，避免直接修改 props。',
  ],
  [
    'url',
    '拼装搜索链接',
    '会用字符串拼接',
    '参数编码',
    '往已有查询参数的 URL 写入含加号、空格和中文的关键词，验证读回原值且不重复编码。',
  ],
  [
    'stack',
    '修复菜单遮挡',
    '会写定位样式',
    '层叠上下文',
    '构造两个有定位和 z-index 的兄弟容器，解释子元素极大层级仍被遮挡并验证修复。',
  ],
  [
    'storage',
    '同步多标签偏好',
    '了解浏览器存储',
    'storage 事件',
    '两个同源标签同步主题，解释写入页和另一页各自的更新来源，验证没有写入循环。',
  ],
  [
    'narrow',
    '处理未知数据',
    '能写基础类型守卫',
    '类型收窄',
    '检查 unknown 输入含有字符串 name，覆盖空值、数组、空对象和合法对象，避免直接断言。',
  ],
  [
    'image',
    '优化响应式图片',
    '熟悉 img 标签',
    '图片候选资源',
    '解释宽度描述符和 sizes 如何参与候选选择，比较不同设备像素比并在开发工具验证。',
  ],
  [
    'form',
    '防止表单误提交',
    '会写 HTML 表单',
    '按钮默认行为',
    '同一表单有清空与提交按钮，验证点击清空不提交并保留回车提交能力。',
  ],
  [
    'clone',
    '隔离设置草稿',
    '了解对象展开',
    '浅拷贝',
    '对嵌套主题颜色做临时编辑，取消后原对象不变，比较浅拷贝和按路径复制。',
  ],
  [
    'observer',
    '实现滚动加载',
    '了解滚动事件',
    '交叉观察',
    '列表底部哨兵连续可见时避免重复加载，解释观察器清理和加载锁的职责。',
  ],
  [
    'memo',
    '优化 Vue 列表统计',
    '会用 ref',
    '计算属性缓存',
    '同一派生值多次读取，对比 computed 和普通方法的执行次数，区分无关状态和依赖变化。',
  ],
  [
    'nullish',
    '读取用户设置',
    '熟悉条件表达式',
    '空值合并',
    '配置允许音量为 0，比较缺失、null、0 和默认音量在两种回退写法下的结果。',
  ],
  [
    'portal',
    '管理 React 弹层',
    '了解 React 组件树',
    'Portal 事件传播',
    '通过 Portal 把弹层挂到 body，解释点击内部按钮如何触发逻辑父组件回调并验证阻止冒泡。',
  ],
  [
    'stream',
    '解析分块文本',
    '熟悉异步循环',
    '增量解码',
    '把一个中文字符的字节切成两段，比较分段直接解码与流式解码并处理末尾刷新。',
  ],
  [
    'viewport',
    '绘制高清画布',
    '能使用 canvas',
    '像素比例',
    '让 CSS 300 乘 150 的画布适应两倍像素比，在重复初始化后仍保持相同逻辑坐标。',
  ],
  [
    'radio',
    '设计单选表单',
    '能写原生输入控件',
    '单选分组',
    '两组独立单选，验证每组只能选择一项、标签可点击且 FormData 包含两个正确值。',
  ],
  [
    'async-loop',
    '处理批量上传',
    '熟悉 async 函数',
    '异步迭代',
    '比较 forEach 异步回调与顺序等待，模拟三次不同耗时的操作并预测完成日志。',
  ],
  [
    'date',
    '展示跨时区时间',
    '会创建 Date 对象',
    '时区格式化',
    '同一 UTC 时间分别在上海和纽约显示，给定冬季输入验证跨日并区分时间戳与展示。',
  ],
  [
    'sticky',
    '制作表格固定表头',
    '会用 CSS 定位',
    '粘性定位',
    '在局部滚动容器内固定表头，对比设置和遗漏 top 的效果，解释滚动祖先的作用。',
  ],
  [
    'map',
    '统计商品访问',
    '会使用数组',
    'Map 键相等性',
    '两次创建内容相同的对象后作为键计数，再改用稳定商品编号，验证两种结果。',
  ],
]
function build(tasks: Task[], start: number) {
  return tasks.map(([id, goal, currentLevel, title, description], i) => {
    const suffix = String(start + i).padStart(12, '0')
    const request: CourseGenerationRequest = {
      generationRunId: '11000000-0000-4000-8000-' + suffix,
      model: q11Inputs[0]!.request.model,
      goal: { title: goal, currentLevel },
      course: {
        taskId: '12000000-0000-4000-8000-' + suffix,
        title,
        description,
        estimatedMinutes: 30,
        knowledgePoints: [{ id, title, description }],
      },
      review: [],
      context: {
        stage: title,
        scenario: goal,
        nextTitles: [],
        previous: [],
        teachingPlan: {
          startingPoint: currentLevel,
          problem: title,
          expectedResult: description,
          handoff: null,
        },
      },
    }
    return { id, request }
  })
}
function freeze({ id, request }: { id: string; request: CourseGenerationRequest }) {
  const model = {
    ...request.model,
    ...COMPACT_COURSE_VERSIONS,
    pricing: {
      currency: 'CNY',
      inputMicrounitsPerMillionTokens: 8000000,
      outputMicrounitsPerMillionTokens: 28000000,
    },
  }
  return { id, request: parseCourseRequest({ ...request, model }).request }
}
export const q12Tasks = [...q11Inputs, ...build(extra, 13)].map(freeze)
export const reservedTasks = build(heldOut, 27).map(freeze)

export const bodyTasks = [
  ...q12Tasks,
  ...build(
    [
      [
        'queue',
        '理解浏览器调度',
        '会写 Promise 回调',
        '微任务入队',
        '对比先注册 then 后调用 queueMicrotask 与反过来的日志，加入嵌套微任务并预测完整顺序。',
      ],
      [
        'box',
        '避免输入框挤出容器',
        '了解 CSS 宽度',
        '盒模型',
        '针对宽度 240px、两侧各 12px 内边距和 2px 边框，验证 content-box 与 border-box 的外宽，避免浏览器默认样式干扰。',
      ],
      [
        'abort',
        '处理取消搜索',
        '了解 fetch 与 async 函数',
        '取消请求',
        '同一信号取消两个进行中的请求，解释为何不能用已经取消的信号重试，并演示如何重新发起搜索。',
      ],
      [
        'reduce',
        '统计购物车数量',
        '会用数组和对象',
        '初始累加值',
        '对比空数组、只有一个商品和两个商品的数量求和，验证 reduce 是否传入数字初始值的区别。',
      ],
    ],
    47,
  ).map(freeze),
]
