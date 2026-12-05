/** The caller's assistant credentials (without secrets) and whether the instance allows the assistant. */
export default defineUserHandler(async (_event, tx, userId) => loadAssistantSettings(tx, userId))
