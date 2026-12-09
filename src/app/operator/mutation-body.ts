// action은 구독 API만 받는다. 다른 작업의 화면 분기값은 전송하지 않는다.
export function operatorMutationBody(body: Record<string, string | number | boolean | null>) {
  const { action, ...fields } = body;
  return action === "start" || action === "end_change" || action === "cancel" ? body : fields;
}
