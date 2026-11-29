const norm = (s: string) => s.trim().toLowerCase();
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when the trigger already appears in the prompt as a whole word or phrase. */
export function hasTrigger(prompt: string, trigger: string): boolean {
  return new RegExp(`(^|[^\\p{L}\\p{N}_])${escapeRe(norm(trigger))}($|[^\\p{L}\\p{N}_])`, "u").test(norm(prompt));
}

/** Append each missing trigger as a comma-separated suffix. Returns the words actually added. */
export function appendTriggers(prompt: string, triggers: string[]): { prompt: string; added: string[] } {
  let next = prompt.replace(/[\s,]+$/, "");
  const added: string[] = [];
  for (const raw of triggers) {
    const t = raw.trim();
    if (!t || hasTrigger(next, t)) continue;
    next = next ? `${next}, ${t}` : t;
    added.push(t);
  }
  return { prompt: added.length ? next : prompt, added };
}

/** Remove previously auto-added triggers, only where they still stand alone between commas. */
export function removeTriggers(prompt: string, triggers: string[]): string {
  if (!triggers.length) return prompt;
  let result = prompt;
  for (const raw of triggers) {
    const t = raw.trim();
    if (!t) continue;
    const pattern = new RegExp(`(^|,\\s*)${escapeRe(t)}(,\\s*|$)`, "gi");
    result = result.replace(pattern, "$1$2");
  }
  return result.replace(/,\s*,/g, ",").replace(/^,\s*|\s*,$/g, "").trim();
}

const PLACEHOLDER = /\{(?:subject|prompt)\}/;

/** Wrap the user's subject in a preset template without stacking on repeat clicks. */
export function applyTemplate(template: string, subject: string): string {
  if (!template) return subject;
  const s = subject.trim().replace(/[,\s]+$/, "");
  if (PLACEHOLDER.test(template)) {
    if (s) return template.replace(PLACEHOLDER, () => s);
    return template.replace(PLACEHOLDER, "").replace(/(^|,)\s*(?=,|\.)/g, "").replace(/^[,.\s]+/, "").replace(/,\s*,/g, ",");
  }
  return s ? `${s}, ${template}` : template;
}
