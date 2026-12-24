import { HumanMessage, SystemMessage } from '@langchain/core/messages'
import { z } from 'zod'

import type {
  LangChainChatModelConfiguration,
  LangChainChatModelFactory,
} from '../models/chat-model.js'
import {
  readLangChainModelUsage,
  type ModelCallResponse,
  type ModelUsage,
} from '../models/model-usage.js'
import {
  courseSchemaDiagnostic,
  type CourseOutputDiagnostic,
  type CourseGenerationOptions,
  type CourseGenerationRequest,
} from './course-generation.js'

// LangChain can turn both JSON and schema failures into parsed=null. Inspect raw text
// only for diagnostics. Never accept the re-parsed candidate or send its content to logs.
function diagnoseOutput(
  response: { parsed: unknown; raw?: unknown },
  schema: z.ZodType,
  error: z.core.$ZodError,
): CourseOutputDiagnostic {
  const raw = z
    .object({
      content: z.unknown().optional(),
      response_metadata: z.object({ finish_reason: z.unknown().optional() }).nullish(),
    })
    .safeParse(response.raw)
  const reason = raw.data?.response_metadata?.finish_reason
  const finishReason =
    z.enum(['length', 'stop', 'content_filter', 'tool_calls', 'function_call']).safeParse(reason)
      .data ?? 'unknown'
  if (finishReason === 'length') return { failureType: 'TRUNCATED', finishReason }
  if (response.parsed != null && typeof response.parsed !== 'string')
    return { ...courseSchemaDiagnostic(error), finishReason }

  const text = raw.data?.content ?? response.parsed
  if (typeof text !== 'string') return { failureType: 'PARSER_REJECTED', finishReason }
  let candidate: unknown
  try {
    candidate = JSON.parse(text)
  } catch {
    return { failureType: 'JSON_PARSE', finishReason }
  }
  const result = schema.safeParse(candidate)
  return result.success
    ? { failureType: 'PARSER_REJECTED', finishReason }
    : { ...courseSchemaDiagnostic(result.error), finishReason }
}

export class CourseGenerationModelError extends Error {
  readonly usage: ModelUsage | null
  readonly diagnostic: CourseOutputDiagnostic | undefined

  constructor(
    readonly code:
      | 'MODEL_CONFIGURATION_ERROR'
      | 'MODEL_UPSTREAM_ERROR'
      | 'MODEL_OUTPUT_INVALID'
      | 'MODEL_ABORTED',
    message: string,
    options?: ErrorOptions & { usage?: ModelUsage | null; diagnostic?: CourseOutputDiagnostic },
  ) {
    super(message, options)
    this.name = 'CourseGenerationModelError'
    this.diagnostic = options?.diagnostic
    this.usage = options?.usage ?? null
  }
}

export async function invokeCourseModel<T>(
  configuration: LangChainChatModelConfiguration,
  createChatModel: LangChainChatModelFactory,
  {
    model,
    name,
    schema,
    baseSystemPrompt,
    payload,
  }: {
    model: CourseGenerationRequest['model']
    name:
      'knowledgeops_course_generation' | 'knowledgeops_course_review' | 'knowledgeops_course_repair'
    schema: z.ZodType<T>
    baseSystemPrompt: string
    payload: object
  },
  options?: CourseGenerationOptions,
): Promise<ModelCallResponse<T>> {
  const { apiKey } = configuration
  if (model.provider !== 'openai' || !apiKey)
    throw new CourseGenerationModelError(
      'MODEL_CONFIGURATION_ERROR',
      'Missing API key or unsupported course provider',
    )
  if (options?.signal?.aborted)
    throw new CourseGenerationModelError('MODEL_ABORTED', 'Course model call aborted')
  try {
    const chatModel = createChatModel({
      apiKey,
      modelName: model.modelName,
      ...(options?.maxOutputTokens !== undefined
        ? { maxOutputTokens: options.maxOutputTokens }
        : {}),
      ...(model.reasoningEffort ? { reasoningEffort: model.reasoningEffort } : {}),
      ...(configuration.baseUrl ? { baseUrl: configuration.baseUrl } : {}),
    })
    const method = configuration.structuredOutputMethod ?? 'jsonSchema'
    const structuredModel = chatModel.withStructuredOutput(schema, {
      name,
      method,
      ...(method === 'jsonSchema' ? { strict: true } : {}),
      includeRaw: true,
    })
    const systemPrompt =
      method === 'jsonMode'
        ? `${baseSystemPrompt}\nReturn JSON matching this JSON Schema exactly:\n${JSON.stringify(z.toJSONSchema(schema))}`
        : baseSystemPrompt

    const response = await structuredModel.invoke(
      [new SystemMessage(systemPrompt), new HumanMessage({ content: JSON.stringify(payload) })],
      options?.signal ? { signal: options.signal } : undefined,
    )
    const usage = readLangChainModelUsage(response.raw)
    if (options?.signal?.aborted)
      throw new CourseGenerationModelError('MODEL_ABORTED', 'Course model call aborted', { usage })
    const parsed = schema.safeParse(response.parsed)
    if (!parsed.success)
      throw new CourseGenerationModelError('MODEL_OUTPUT_INVALID', 'Invalid course model output', {
        usage,
        diagnostic: diagnoseOutput(response, schema, parsed.error),
      })
    // Partial JSON can still be valid, e.g. a truncated review with an empty issue list.
    const reason = response.raw?.response_metadata?.finish_reason
    if (reason && reason !== 'stop')
      throw new CourseGenerationModelError('MODEL_OUTPUT_INVALID', 'Incomplete course response', {
        usage,
        diagnostic:
          reason === 'length'
            ? { failureType: 'TRUNCATED', finishReason: 'length' }
            : { failureType: 'PARSER_REJECTED' },
      })
    return { candidate: parsed.data, usage }
  } catch (error: unknown) {
    if (error instanceof CourseGenerationModelError) throw error
    if (options?.signal?.aborted)
      throw new CourseGenerationModelError('MODEL_ABORTED', 'Course model call aborted')
    if (error instanceof z.core.$ZodError || error instanceof SyntaxError)
      throw new CourseGenerationModelError('MODEL_OUTPUT_INVALID', 'Invalid course model output', {
        diagnostic:
          error instanceof SyntaxError
            ? { failureType: 'JSON_PARSE' }
            : courseSchemaDiagnostic(error),
      })
    throw new CourseGenerationModelError('MODEL_UPSTREAM_ERROR', 'Course model call failed')
  }
}
