import { eq } from 'drizzle-orm'
import { ASSISTANT_CLIENT_ID, assistantRequestSchema, type AssistantEvent } from '#shared/assistant'
import { todayIn } from '#shared/digests'

/** Requests per person and hour (each may take several model steps). */
const RATE_LIMIT = 120

/**
 * The built-in assistant (cookie only: /api/assistant is not a token route).
 * The browser sends the whole conversation; the reply streams back as
 * newline-delimited JSON (AssistantEvent). The model's tool calls are the MCP
 * tools run as the signed-in person with their session cookie, so routes and
 * RLS decide what it sees and changes, limited to the boards whose owners
 * turned the assistant on (withUser, ASSISTANT_CLIENT_ID). The person's own
 * credential pays for it.
 */
export default defineEventHandler(async (event) => {
  const { userId, session } = await requireSessionUser(event)
  const body = await readValidated(event, assistantRequestSchema)

  const setup = await withUser(userId, async (tx) => {
    const settings = await loadAssistantSettings(tx, userId)
    const credential = body.provider
      ? settings.credentials.find(c => c.provider === body.provider)
      : settings.credentials[0]
    const secret = credential ? await loadAssistantSecret(tx, credential.provider) : null
    const [me] = await tx.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, userId))
    const boardId = body.context?.boardId
    const cardId = body.context?.cardId
    const [board] = boardId
      ? await tx.select({ name: schema.boards.name, assistantEnabled: schema.boards.assistantEnabled }).from(schema.boards).where(eq(schema.boards.id, boardId))
      : []
    const [card] = cardId
      ? await tx.select({ title: schema.cards.title }).from(schema.cards).where(eq(schema.cards.id, cardId))
      : []
    return { enabled: settings.enabled, credential, secret, name: me?.name ?? '', boardName: board?.name, boardDisabled: board ? !board.assistantEnabled : false, cardTitle: card?.title }
  }, clientIdOf(event), session)

  if (!setup.enabled) {
    throw createError({ statusCode: 403, statusMessage: 'The assistant is turned off on this instance', data: { problem: 'disabled' } })
  }
  if (setup.boardDisabled) {
    throw createError({ statusCode: 403, statusMessage: 'The assistant is turned off on this board', data: { problem: 'boardDisabled' } })
  }
  if (!setup.credential) {
    throw createError({ statusCode: 409, statusMessage: 'Add your API key in your account settings first', data: { problem: 'noCredential' } })
  }
  if (!setup.secret) {
    throw createError({ statusCode: 409, statusMessage: 'Your stored key cannot be read; enter it again', data: { problem: 'badCredential' } })
  }
  await rateLimit(`assistant:${userId}`, RATE_LIMIT, 60 * 60_000)

  const tools = mcpTools({
    cookie: getHeader(event, 'cookie') ?? '',
    ip: getRequestIP(event, { xForwardedFor: true }) ?? '',
    // Not the tab's id: its board view should reload after the assistant's changes.
    clientId: ASSISTANT_CLIENT_ID,
    canWrite: true,
  })
  let timeZone = body.timeZone
  let today: string
  try {
    today = todayIn(timeZone ?? 'UTC')
  }
  catch {
    timeZone = undefined
    today = todayIn('UTC')
  }
  const system = {
    stable: assistantInstructions,
    context: assistantContext({
      name: setup.name, today, timeZone, locale: body.locale,
      boardId: setup.boardName !== undefined ? body.context?.boardId : undefined, boardName: setup.boardName,
      cardId: setup.cardTitle !== undefined ? body.context?.cardId : undefined, cardTitle: setup.cardTitle,
    }),
  }

  const abort = new AbortController()
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (e: AssistantEvent) => {
        if (!abort.signal.aborted) controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`))
      }
      try {
        await runAssistant(body.messages, body.confirm, {
          adapter: assistantAdapters[setup.credential!.provider],
          secret: setup.secret!,
          model: setup.credential!.model,
          system,
          tools,
          emit,
          signal: abort.signal,
        })
      }
      catch (err) {
        if (err instanceof AssistantProviderError) emit({ type: 'error', message: err.message, problem: err.problem })
        else if (!abort.signal.aborted) {
          console.error('assistant failed', err)
          emit({ type: 'error', message: 'The assistant failed', problem: 'provider' })
        }
      }
      finally {
        if (!abort.signal.aborted) controller.close()
      }
    },
    cancel() { abort.abort() },
  })
  setResponseHeaders(event, {
    'content-type': 'application/x-ndjson; charset=utf-8',
    'cache-control': 'no-cache',
    'x-accel-buffering': 'no',
  })
  return sendStream(event, stream)
})
