// The caller-side session state lives in @qvac/inference, which a direct host
// uses for its in-process sessions too. This file keeps the SDK's import path.
export {
  OWNER_HANDLE_ID,
  assertOwnerModelUsable,
  assertSessionUsable,
  awaitSessionUsable,
  bindSession,
  createSessionRecord,
  endAllSessions,
  endSession,
  hasClientSessions,
  isModelHeldBySession,
  isSessionEnded,
  recordHeldModel,
  releaseHeldModel,
  resetSessionRegistry,
  sessionOf,
  trackedSessionCount,
  type SessionEndReason,
  type SessionRecord
} from '@qvac/inference/surface'
