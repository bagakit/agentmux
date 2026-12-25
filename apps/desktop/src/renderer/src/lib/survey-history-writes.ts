// Join ongoing index updates to the renderer checkpoint. A missing optional
// history must never veto sending the task or saving the original conversation.
const writing = new Set<Promise<void>>()

export function trackSurveyHistoryWrite(write: Promise<void>) {
  writing.add(write)
  void write.finally(() => writing.delete(write))
}

export function surveyHistoryPending() { return writing.size > 0 }
export async function checkpointSurveyHistory() { await Promise.all(writing) }
