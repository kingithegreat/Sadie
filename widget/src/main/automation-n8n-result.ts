/**
 * Turn an n8n webhook response into the text shown as the automation's
 * result in HomeBot. Shared by the automation runner (ipc-handlers.ts) and
 * the live n8n test, so the test checks the same parsing the app uses.
 */
export function extractN8nRunResult(data: any): string {
  const text = data?.output
    || data?.data?.assistant?.content
    || data?.message?.content
    || data?.result
    || (typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  return typeof text === 'string' ? text : JSON.stringify(text, null, 2);
}
