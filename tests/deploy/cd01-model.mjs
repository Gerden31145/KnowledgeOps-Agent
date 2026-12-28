import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'

// Transport fixture only: production Worker/LangChain still parse and validate this response.
export const plan = {
  scenarios: [{ id: 'deployment', description: 'Deploy a small web application with Docker.' }],
  stages: [
    {
      title: 'CD01 container exercise',
      tasks: ['image', 'network', 'storage'].map((topic, index) => ({
        id: `learn-${topic}`,
        title: `Explain Docker ${topic}`,
        description: `Learn how Docker ${topic} works through a container deployment scenario.`,
        type: 'COURSE',
        estimatedMinutes: 30,
        knowledgePoints: [
          {
            id: `docker-${topic}`,
            title: `Docker ${topic}`,
            description: `Understand the role and basic use of Docker ${topic}.`,
          },
        ],
        dependsOnTaskIds: index === 0 ? [] : ['learn-image'],
        teaching: {
          scenarioId: 'deployment',
          startingPoint: index === 0 ? 'A local web application' : 'A packaged application image',
          problem: `How does Docker ${topic} affect the application?`,
          expectedResult: `Explain a deployment decision involving Docker ${topic}.`,
          handoff: index === 0 ? 'Connect the container and persist data.' : null,
        },
      })),
    },
  ],
}

export const course = {
  sections: ['Image layers', 'Build an image', 'Run a container'].map((title, i) => ({
    id: `image-${i}`,
    title,
    blocks: [
      { type: 'text', text: `Synthetic lesson about ${title}.` },
      ...(i === 0
        ? []
        : [
            {
              type: 'code',
              id: i === 1 ? 'build' : 'run',
              language: 'shell',
              code: i === 1 ? 'docker build -t demo .' : 'docker run demo',
            },
          ]),
    ],
  })),
  teachingSummary: {
    concepts: ['Docker image'],
    progress: 'Packaged the application.',
    openProblem: 'How do containers connect?',
    exampleBlockIds: ['build', 'run'],
  },
  exercises: {
    multipleChoice: [1, 2, 3, 4].map((i) => ({
      id: `choice-${i}`,
      knowledgePointId: 'docker-image',
      prompt: `Synthetic question ${i}`,
      options: ['a', 'b', 'c', 'd'].map((id) => ({ id, text: id })),
      correctOptionId: 'a',
      explanation: 'Synthetic explanation.',
    })),
    followUp: {
      id: 'follow-up',
      knowledgePointIds: ['docker-image'],
      prompt: 'How do you package the app?',
      rubric: ['Explain layers.'],
      referenceAnswer: 'Synthetic reference answer.',
    },
  },
}

export const compactCourse = {
  sections: course.sections.map(({ title, blocks }) => ({
    title,
    blocks: [
      ...blocks.map((block) =>
        block.type === 'code'
          ? { type: block.type, language: block.language, code: block.code, reuse: true }
          : block,
      ),
      ...blocks
        .filter((block) => block.type === 'code')
        .map((block) => ({
          type: 'code',
          language: 'shell',
          code: block.id === 'build' ? 'docker image ls' : 'docker ps',
          reuse: true,
        })),
    ],
  })),
  teachingSummary: {
    concepts: course.teachingSummary.concepts,
    progress: course.teachingSummary.progress,
    openProblem: course.teachingSummary.openProblem,
  },
  multipleChoice: course.exercises.multipleChoice.map(
    ({ knowledgePointId, prompt, explanation }) => ({
      knowledgePointId,
      prompt,
      explanation,
      options: { A: 'a', B: 'b', C: 'c', D: 'd' },
      correctAnswer: 'A',
    }),
  ),
  followUp: {
    knowledgePointIds: course.exercises.followUp.knowledgePointIds,
    prompt: course.exercises.followUp.prompt,
    rubric: course.exercises.followUp.rubric,
    referenceAnswer: course.exercises.followUp.referenceAnswer,
  },
}

export function createModelServer() {
  let calls = 0
  return createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json')
    if (request.method === 'GET' && request.url === '/health') {
      response.end(JSON.stringify({ fixture: 'cd01-model', calls }))
      return
    }
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(404).end(JSON.stringify({ error: 'Unknown fixture route' }))
      return
    }
    try {
      let body = ''
      for await (const chunk of request) {
        body += chunk.toString()
        if (body.length > 262_144) throw new Error('Fixture body too large')
      }
      const input = JSON.parse(body)
      if (
        input.model !== 'cd01-fake' ||
        request.headers.authorization !== 'Bearer cd01-synthetic-key'
      ) {
        response
          .writeHead(400)
          .end(JSON.stringify({ error: 'Only CD01 synthetic requests allowed' }))
        return
      }
      const data = JSON.parse(input.messages.at(-1).content)
      const question = data.promptVersion === 'course-question-v3'
      if (question) {
        const source = data.section?.blocks?.find((block) => block.type === 'code')
        if (
          !source?.code.includes(data.selectedText) ||
          /referenceAnswer|correctOptionId|teachingSummary|rubric/.test(
            input.messages.at(-1).content,
          )
        )
          throw new Error('Expected only the selected lesson material')
      } else if (
        data.course &&
        (data.context?.scenario?.text ?? data.context?.scenario) !== plan.scenarios[0].description
      )
        throw new Error('Expected a frozen course context')
      else if (data.course && (input.max_tokens ?? input.max_completion_tokens) !== 16_384)
        throw new Error('Missing course output allowance')
      const candidate = question
        ? { answer: 'Synthetic explanation of the selected code.' }
        : data.draft
          ? reviewOrRepair(data)
          : data.course
            ? data.model.promptVersion === 'course-generation-v6'
              ? compactCourse
              : course
            : plan
      calls += 1
      response.end(
        JSON.stringify({
          id: `cd01-completion-${calls}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: 'cd01-fake',
          choices: [
            {
              index: 0,
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(candidate) },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 200, total_tokens: 300 },
        }),
      )
      console.log(JSON.stringify({ event: 'cd01-model-response', calls }))
    } catch {
      response.writeHead(400).end(JSON.stringify({ error: 'Invalid fixture request' }))
    }
  })
}

const buildPrompt = 'What command builds an image from a Dockerfile?'
const runPrompt = 'What command starts a new container from an image?'

function reviewOrRepair({ draft, targets, summaryIssues }) {
  const [first, , third] = draft.exercises.multipleChoice
  if (targets) {
    if (
      !Array.isArray(summaryIssues) ||
      summaryIssues.length !== 0 ||
      targets.length !== 2 ||
      targets[0].target !== 'R1' ||
      targets[0].path !== 'draft.exercises.multipleChoice.0' ||
      targets[0].issues[0].evidence.quote !== first.prompt ||
      targets[1].target !== 'R2' ||
      targets[1].path !== 'draft.exercises.multipleChoice.2' ||
      targets[1].issues[0].evidence.quote !== third.prompt
    )
      throw new Error('Expected only the two flagged questions')
    const options = { A: 'docker build', B: 'docker run', C: 'docker ps', D: 'docker stop' }
    return {
      teachingSummary: null,
      replacements: [
        {
          target: 'R2',
          content: {
            prompt: runPrompt,
            options,
            correctAnswer: 'B',
            explanation: 'docker run creates and starts a container.',
          },
        },
        {
          target: 'R1',
          content: {
            prompt: buildPrompt,
            options,
            correctAnswer: 'A',
            explanation: 'docker build reads the Dockerfile.',
          },
        },
      ],
    }
  }
  if (first.prompt.text === buildPrompt && third.prompt.text === runPrompt) return { issues: [] }
  return {
    issues: [first, third].map(({ prompt }, i) => ({
      category: 'EXERCISE',
      evidence: { ref: prompt.ref, quote: prompt.text },
      basis: null,
      impact: 'A placeholder cannot assess the lesson.',
      repairGoal: i ? 'Ask about the run command.' : 'Ask about the build command.',
    })),
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createModelServer()
  server.listen(4100, '0.0.0.0', () => console.log(JSON.stringify({ event: 'cd01-model-ready' })))
  process.once('SIGTERM', () => server.close())
  process.once('SIGINT', () => server.close())
}
