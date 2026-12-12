import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildBundle, validateBundle, RELEASE_ASSET } from './release-bundle.mjs';

const bundle = buildBundle(fileURLToPath(new URL('../', import.meta.url)));
validateBundle(bundle);
const encoded = `${JSON.stringify(bundle)}\n`;
if (Buffer.byteLength(encoded) > 16 * 1024 * 1024) throw new Error('Encoded release exceeds the download limit.');
writeFileSync(process.argv[2] ?? RELEASE_ASSET, encoded, { flag: 'wx' });
console.log(`Built ${RELEASE_ASSET} for v${bundle.version}`);
