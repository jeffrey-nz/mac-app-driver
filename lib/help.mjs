// --help must never run the command: imported FIRST, it prints the entry script's opening
// /** … */ block and exits before any other import runs.
import fs from 'node:fs';

if (process.argv[1] && process.argv.slice(2).some((a) => a === '--help' || a === '-h')) {
  const doc = fs.readFileSync(process.argv[1], 'utf8').match(/\/\*\*([\s\S]*?)\*\//);
  console.log(`\n${doc ? doc[1].replace(/^[ \t]*\* ?/gm, '').trim() : 'no usage header'}\n`);
  process.exit(0);
}
