import { WAITING_FOR_RUNS } from "../shared/repo-push-reasons";

export async function repoDeployOutcome(response: Response) {
  const result = await response.json();
  if (response.status === 422 && result.reason === "runs in flight" && result.issues?.length === 0 && result.blockedBy?.length) {
    return { status: "queued", reason: WAITING_FOR_RUNS };
  }
  return response.ok ? { status: "success", reason: result.warnings?.length ? JSON.stringify(result.warnings) : undefined }
    : { status: "failed", reason: JSON.stringify(result) };
}
