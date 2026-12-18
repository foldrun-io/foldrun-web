import { projectResponseNames } from "@/server/project-response-names";

/** Adapt the HTTP fields to the records shared by the dashboard and server-rendered pages. */
export async function dashboardJson(response: Response, method = "GET"): ReturnType<Response["json"]> {
  const body = await response.json();
  return response.url ? projectResponseNames(method, new URL(response.url).pathname, body, true) : body;
}
