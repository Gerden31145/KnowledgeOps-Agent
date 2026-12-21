import type { CourseGenerationRequest } from '../../src/index.js'

// 复测旧版时不能引用会随新版本升级的默认常量。
export const baselineModel = {
  catalogId: 'glm-primary',
  provider: 'openai',
  modelName: 'glm-5.3',
  reasoningEffort: 'low',
  promptVersion: 'course-generation-v4',
  outputSchemaVersion: 'course-generation-output-v2',
} as const

export const baselineMethod = 'jsonMode'

// history 只给评审和后续 B 组构造上下文。A 组只传 request。
export const courseBaselineCases = [
  {
    id: 'search',
    history: {
      route: '输入防抖 → 请求竞态 → 搜索缓存',
      previous: [
        {
          version: 'debounce-v1',
          summary: 'Vue 搜索框停止输入 300ms 后调用 search，未处理已发出的旧请求。',
          example: 'async function search(q) { results.value = await fetchProducts(q) }',
        },
      ],
    },
    request: {
      generationRunId: '11000000-0000-4000-8000-000000000001',
      model: baselineModel,
      goal: {
        title: '优化 Vue 商品搜索体验',
        currentLevel: '会使用 ref 和 async/await，刚学过防抖。',
      },
      course: {
        taskId: '12000000-0000-4000-8000-000000000001',
        title: '处理搜索请求竞态',
        description: '演示先搜 iPhone 后搜 iPad 时的乱序回包，并验证如何只展示最新结果。',
        estimatedMinutes: 45,
        knowledgePoints: [
          {
            id: 'race',
            title: '请求竞态',
            description: '区分请求发出和返回的顺序，阻止旧结果覆盖。',
          },
        ],
      },
      review: [],
    },
  },
  {
    id: 'switch',
    history: {
      route: '浏览器缓存 → 搜索请求重试 → 订单提交 → 订单状态查询',
      previous: [
        {
          version: 'retry-v1',
          summary: '浏览器对商品搜索 GET 超时做过一次有限重试，只讨论了读取。',
          example: "fetch('/products?q=tea')",
        },
      ],
    },
    request: {
      generationRunId: '11000000-0000-4000-8000-000000000002',
      model: baselineModel,
      goal: {
        title: '复习浏览器网络请求与失败恢复',
        currentLevel: '能用 fetch 发起请求，了解超时。',
      },
      course: {
        taskId: '12000000-0000-4000-8000-000000000002',
        title: '订单提交超时后如何重试',
        description: '解释创建订单时响应丢失的后果，设计能防止重复下单的重试方式。',
        estimatedMinutes: 45,
        knowledgePoints: [
          {
            id: 'idempotency',
            title: '提交幂等',
            description: '理解同一次下单重试时服务端的去重责任。',
          },
        ],
      },
      review: [],
    },
  },
  {
    id: 'principle',
    history: { route: '事件循环 → 浏览器渲染 → 页面性能分析', previous: [] },
    request: {
      generationRunId: '11000000-0000-4000-8000-000000000003',
      model: baselineModel,
      goal: { title: '理解浏览器调度原理', currentLevel: '熟悉 Vue 3，能读懂 Promise 和定时器。' },
      course: {
        taskId: '12000000-0000-4000-8000-000000000003',
        title: '理解浏览器事件循环',
        description: '通过最小实验预测同步代码、微任务和定时器的先后顺序，并解释渲染时机。',
        estimatedMinutes: 30,
        knowledgePoints: [
          {
            id: 'event-loop',
            title: '事件循环',
            description: '理解任务、微任务与渲染之间的调度顺序。',
          },
        ],
      },
      review: [],
    },
  },
  {
    id: 'branch',
    history: {
      route: 'Promise 基础 → 并发加载，与 Promise 基础 → 路由预取并行',
      previous: [{ version: 'promise-v1', summary: null, example: null }],
      unrelated: { version: 'prefetch-v2', summary: '另一路由分支使用 preloadRoute 预取页面。' },
    },
    request: {
      generationRunId: '11000000-0000-4000-8000-000000000004',
      model: baselineModel,
      goal: {
        title: '处理异步页面中的部分失败',
        currentLevel: '能编写单个异步请求，容易混淆失败和取消。',
      },
      course: {
        taskId: '12000000-0000-4000-8000-000000000004',
        title: '并发加载用户资料和动态',
        description: '在两个独立请求中模拟一个失败，解释另一请求的状态，并显示可用结果。',
        estimatedMinutes: 45,
        knowledgePoints: [
          {
            id: 'promise-all',
            title: '聚合失败',
            description: '解释 Promise.all 拒绝后其他请求的状态。',
          },
          { id: 'all-settled', title: '独立结果', description: '按每个 Promise 的结果分别渲染。' },
        ],
      },
      review: [
        {
          knowledgePointId: '13000000-0000-4000-8000-000000000004',
          key: 'promise-all',
          title: '聚合失败',
          mastery: 'WEAK',
          misconceptionTags: ['误以为 Promise.all 拒绝会自动取消其他请求'],
        },
      ],
    },
  },
] as const satisfies readonly {
  id: string
  history: {
    route: string
    previous: { version: string; summary: string | null; example: string | null }[]
    unrelated?: { version: string; summary: string }
  }
  request: CourseGenerationRequest
}[]
