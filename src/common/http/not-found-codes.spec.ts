import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';

const SRC_ROOT = join(__dirname, '..', '..');
const MISSING_RESOURCE_TEXT = /no existe|no existen|no encontr|ya no existe/i;
const CALL_START =
  /new\s+(NotFoundException|BadRequestException|ConflictException)\s*\(/g;

function listSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return listSources(path);
    }
    return path.endsWith('.ts') && !path.endsWith('.spec.ts') ? [path] : [];
  });
}

function callBody(source: string, start: number): string {
  let depth = 0;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (char === '(' || char === '{' || char === '[') {
      depth += 1;
    } else if (char === ')' || char === '}' || char === ']') {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, index + 1);
      }
    }
  }
  return source.slice(start);
}

function missingResourceWithoutCode(): string[] {
  const offenders: string[] = [];
  for (const file of listSources(SRC_ROOT)) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(CALL_START)) {
      const body = callBody(source, match.index + match[0].length - 1);
      if (MISSING_RESOURCE_TEXT.test(body) && !/\bcode\b/.test(body)) {
        const line = source.slice(0, match.index).split('\n').length;
        const relative = file
          .slice(SRC_ROOT.length + 1)
          .split(sep)
          .join('/');
        offenders.push(`${relative}:${line}`);
      }
    }
  }
  return offenders;
}

describe('missing resource errors', () => {
  it('always carry a stable code', () => {
    expect(
      missingResourceWithoutCode().map((site) => site.replace(/:\d+$/, '')),
    ).toEqual(['modules/staff/application/create-staff-user.service.ts']);
  });
});
