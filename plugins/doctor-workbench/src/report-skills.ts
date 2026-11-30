import { readFileSync } from 'node:fs';

export const reportSkills = ['medical-evidence-synthesis', 'medical-report-editing'] as const;

const guidance = reportSkills.map(name => readFileSync(new URL(`../skills/${name}/SKILL.md`, import.meta.url), 'utf8')
  .replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, '').trim()).join('\n\n');

export function withReportSkills(prompt: string): string {
  return prompt + '\n\n' + guidance;
}
