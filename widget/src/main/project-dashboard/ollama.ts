/**
 * Optional one-line summaries from LOCAL Ollama only (127.0.0.1:11434).
 * No paid model API is ever called. Off by default.
 */
import type { HttpGet } from './http';
import type { ProjectCard } from './types';

export const OLLAMA_URL = 'http://127.0.0.1:11434';

export function summaryPrompt(card: ProjectCard): string {
  const facts = [
    `Project: ${card.name}`,
    card.goal && `Goal: ${card.goal}`,
    `Status: ${card.status.replace(/_/g, ' ')} (${card.statusReasons.join('; ')})`,
    card.repo?.lastCommit && `Last commit: ${card.repo.lastCommit.message} (${card.repo.lastCommit.date})`,
    card.repo && `Open PRs: ${card.repo.openPulls.map(p => `#${p.number} ${p.title}${p.draft ? ' (draft)' : ''}`).join(', ') || 'none'}`,
    card.nextStep && `Next step: ${card.nextStep}`,
    card.blocker && `Blocker: ${card.blocker}`,
  ].filter(Boolean).join('\n');
  return `In one plain sentence of at most 25 words, say where this project is up to. No preamble.\n\n${facts}`;
}

export async function ollamaSummary(http: HttpGet, model: string, card: ProjectCard): Promise<string | undefined> {
  const res = await http(`${OLLAMA_URL}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, prompt: summaryPrompt(card), stream: false, options: { temperature: 0.2, num_predict: 60 } }),
    timeoutMs: 30_000,
  });
  if (res.status >= 400) throw new Error(`Ollama HTTP ${res.status}`);
  const text = (JSON.parse(res.body) as { response?: unknown }).response;
  return typeof text === 'string' ? text.trim().split('\n')[0].slice(0, 240) || undefined : undefined;
}
