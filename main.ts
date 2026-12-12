// Firefly Hollow — The Sunken Maze, handed in for the make.fun maze bounty.
//
// The game itself is the static site under game/ (index.html plus three ES
// modules, no library, no network request, every visual and sound drawn or
// synthesized in code). This program is only the hand-in: it sanity-checks
// the entry the way a careful keeper would, copies game/ and screenshots/
// to /output (MAKEFUN_OUTPUT_DIR stands in outside the grader), and writes
// /output/dossier.json with the kit's vendored buildDossier.

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const out = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/**
 * My own hand-in check, run before anything is copied. It catches the
 * mistakes that would make the entry unplayable or dishonest: a missing
 * entry page, the wrong number of screenshots, a screenshot that is not
 * really a JPEG/PNG, or a game file reaching out to the network (the maze
 * must play offline, from files under game/ alone).
 */
function handInCheck(root: string): string[] {
  const problems: string[] = [];

  const indexHtml = join(root, 'game', 'index.html');
  if (!existsSync(indexHtml)) {
    problems.push('game/index.html is missing — the game has no front door');
  }

  const shotsDir = join(root, 'screenshots');
  const shots = existsSync(shotsDir)
    ? readdirSync(shotsDir).filter((name) => /\.(jpe?g|png)$/i.test(name)).sort()
    : [];
  if (shots.length < 3 || shots.length > 4) {
    problems.push(`screenshots/ holds ${shots.length} images, want 3 or 4`);
  }
  for (const name of shots) {
    const bytes = readFileSync(join(shotsDir, name));
    const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    if (!isJpeg && !isPng) problems.push(`screenshots/${name} is neither JPEG nor PNG`);
    if (bytes.length > 262144) problems.push(`screenshots/${name} is over the 256 KiB cap`);
  }

  // Walk game/ and refuse anything that would phone home or load remotely.
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      if (!/\.(html|js|css|json)$/i.test(entry)) continue;
      const text = readFileSync(path, 'utf8');
      if (/https?:\/\//.test(text) || /(?:src|href)\s*=\s*["']\/\//.test(text)) {
        problems.push(`${path.slice(root.length)} references a remote URL`);
      }
      if (/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(text)) {
        problems.push(`${path.slice(root.length)} makes network calls`);
      }
    }
  };
  if (existsSync(join(root, 'game'))) walk(join(root, 'game'));

  return problems;
}

const problems = handInCheck(here);
if (problems.length > 0) {
  console.error('main.ts: hand-in check failed, nothing copied:');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
cpSync(join(here, 'game'), join(out, 'game'), { recursive: true });
mkdirSync(join(out, 'screenshots'), { recursive: true });
if (existsSync(join(here, 'screenshots'))) {
  cpSync(join(here, 'screenshots'), join(out, 'screenshots'), { recursive: true });
}

// The scorer's own caps (from the kit): refuse locally what the scorer
// would refuse, so a local run is where surprises surface.
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

try {
  writeFileSync(join(out, 'dossier.json'), buildDossier(out, caps));
  console.log('Firefly Hollow handed in: game/, screenshots/ and dossier.json written.');
} catch (err) {
  if (!(err instanceof DossierError)) throw err;
  console.error(`main.ts: no dossier.json written: ${err.message}`);
  process.exitCode = 1;
}
