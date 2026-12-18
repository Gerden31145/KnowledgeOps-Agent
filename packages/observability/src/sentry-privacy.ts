import type { ErrorEvent, NodeOptions } from '@sentry/node'

const allowedTagNames = new Set([
  'service',
  'requestId',
  'runId',
  'generationRunId',
  'submissionId',
  'planId',
  'taskId',
])

export const courseFailureTags = [
  'errorCode',
  'failureType',
  'finishReason',
  'validationPath',
  'validationCode',
  'model',
  'outputTokens',
] as const

export const sentryPrivacyOptions = {
  dataCollection: {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
    frameContextLines: 0,
  },
  includeLocalVariables: false,
  maxBreadcrumbs: 0,
  sendClientReports: false,
  tracePropagationTargets: [],
  tracesSampleRate: 0,
  profileSessionSampleRate: 0,
  beforeBreadcrumb: () => null,
  beforeSendLog: () => null,
  beforeSendMetric: () => null,
} satisfies Partial<NodeOptions>

export function sanitizeSentryEvent(event: ErrorEvent): ErrorEvent {
  const sanitized = { ...event }
  const userId = event.user?.id

  delete sanitized.breadcrumbs
  delete sanitized.contexts
  delete sanitized.extra
  delete sanitized.fingerprint
  delete sanitized.logentry
  delete sanitized.measurements
  delete sanitized.message
  delete sanitized.request
  delete sanitized.sdkProcessingMetadata
  delete sanitized.server_name
  delete sanitized.spans
  delete sanitized.threads
  delete sanitized.transaction
  delete sanitized.user

  if (userId !== undefined) sanitized.user = { id: String(userId) }
  if (event.tags) {
    const courseFailure =
      event.tags.service === 'worker' &&
      event.exception?.values?.some((value) => value.type === 'CourseGenerationFailure')
    sanitized.tags = Object.fromEntries(
      Object.entries(event.tags)
        .filter(
          ([name]) =>
            allowedTagNames.has(name) ||
            (courseFailure && courseFailureTags.some((tag) => tag === name)),
        )
        .map(([name, value]) => [name, String(value)]),
    )
  }

  if (sanitized.exception?.values) {
    sanitized.exception.values = sanitized.exception.values.map((exception) => ({
      ...exception,
      value: '[Removed error message]',
      ...(exception.mechanism
        ? {
            mechanism: {
              type: exception.mechanism.type,
              ...(exception.mechanism.handled !== undefined
                ? { handled: exception.mechanism.handled }
                : {}),
            },
          }
        : {}),
      ...(exception.stacktrace
        ? {
            stacktrace: {
              ...exception.stacktrace,
              ...(exception.stacktrace.frames
                ? {
                    frames: exception.stacktrace.frames.map((frame) => {
                      const sanitizedFrame = { ...frame }
                      delete sanitizedFrame.context_line
                      delete sanitizedFrame.module_metadata
                      delete sanitizedFrame.post_context
                      delete sanitizedFrame.pre_context
                      delete sanitizedFrame.vars
                      return sanitizedFrame
                    }),
                  }
                : {}),
            },
          }
        : {}),
    }))
  }

  return sanitized
}
