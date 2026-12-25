import { readJsonRequest } from "@/lib/json-request";
import { HelpdeskError } from "@/modules/helpdesk";

export { PRIVATE_HEADERS } from "@/lib/json-request";
export const readHelpdeskJson = (request: Request, allowed: readonly string[], max: number) =>
  readJsonRequest(request, allowed, max, (message) => new HelpdeskError("INPUT", message));
