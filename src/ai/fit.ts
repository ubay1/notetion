import { Msg, ProviderError } from "./clients";

/** How much `fitMessages` can leave out: 0 is nothing. */
export const MAX_LEVEL = 3;

export const isTooLarge = (e: unknown): boolean =>
  e instanceof ProviderError &&
  (e.status === 413 || (e.status === 400 && /context.?(length|window)|too (large|long|many tokens)|maximum.{0,20}tokens/i.test(e.message)));

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}… (shortened)` : s);

function shorten(m: Msg, keepCalls: boolean): Msg {
  if (typeof m.content === "string") {
    return { ...m, content: m.content.replace(/<selection [\s\S]*<\/selection>/, "(selected blocks left out; read the page if you need them)") };
  }
  const content = (m.content ?? []).map((b) => {
    if (b.type === "tool_result" && typeof b.content === "string") return { ...b, content: cut(b.content, 300) };
    if (b.type === "tool_use" && !keepCalls) {
      const input = Object.entries(b.input as Record<string, unknown>).map(([k, v]) => [k, typeof v === "string" ? cut(v, 200) : v]);
      return { ...b, input: Object.fromEntries(input) };
    }
    return b;
  });
  // Unchanged messages stay the same object, which keeps their original form usable.
  return JSON.stringify(content) === JSON.stringify(m.content) ? m : ({ ...m, content } as Msg);
}

/**
 * The conversation made smaller for a model that refused its size. The current request always stays:
 * 1 shortens what earlier requests read and wrote, 2 drops earlier requests, 3 also shortens finished steps of this one.
 */
export function fitMessages(messages: Msg[], level: number, keepCalls: boolean): Msg[] {
  if (!level) return messages;
  let start = messages.length - 1;
  while (start > 0 && !(messages[start].role === "user" && typeof messages[start].content === "string")) start--;
  const earlier = level === 1 ? messages.slice(0, start).map((m) => shorten(m, keepCalls)) : [];
  const current = messages.slice(start);
  // The request itself and the latest step are needed in full.
  const steps = level < 3 ? current : current.map((m, i) => (i === 0 || i >= current.length - 2 ? m : shorten(m, keepCalls)));
  return [...earlier, ...steps];
}

/** Seconds the provider asks to wait. Browsers often hide the header, so the message is checked too. */
export function waitTime(e: ProviderError): number {
  if (e.retryAfter) return e.retryAfter;
  const m = e.message.match(/try again in (?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)(ms|s))?/i);
  if (!m) return 0;
  const [, h, min, n, unit] = m;
  return Number(h ?? 0) * 3600 + Number(min ?? 0) * 60 + (n ? Number(n) / (unit === "ms" ? 1000 : 1) : 0);
}

export function tooLargeMessage(e: ProviderError): string {
  const limit = e.message.match(/limit:? (\d+)/i)?.[1];
  const asked = e.message.match(/requested:? (\d+)/i)?.[1];
  const n = (s: string) => Number(s).toLocaleString("en-US");
  const size = limit && asked
    ? `This request needs about ${n(asked)} tokens, but your plan allows ${n(limit)}${/per minute|TPM/i.test(e.message) ? " per minute" : ""} for this model.`
    : `This request is too large for this model. (${e.message})`;
  return `${size} Select fewer blocks, or use a plan or provider with a higher limit.`;
}
