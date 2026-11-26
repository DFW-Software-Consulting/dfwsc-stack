// Data for the DFWSC Stack rebrand of the vendored upstream (see UPSTREAM.md).
// This file must name the old tokens, so it is on the audit keep-list.

export const UPSTREAM = {
  repo: 'https://github.com/TheDThompsonDev/cyc-stack',
  tag: 'v0.11.0',
  pinTag: 'cyc-upstream-pin',
  pinSha: 'd68f5bc48232a213c7ec86e5d9c21685bb51ad76',
  vendorBranch: 'vendor/rebranded-upstream',
};

// Ordered content rules, applied to file text and, with the same rules, to every path.
// A letter on either side of `cyc` means it is part of another word (lifecycle, cycle,
// bicycle, cyclic, oldCycle), so the generic rules use letter boundaries.
export const RULES = [
  { name: 'github owner/repo', from: /TheDThompsonDev\/cyc-stack/g, to: 'DFW-Software-Consulting/dfwsc-stack' },
  { name: 'github owner', from: /TheDThompsonDev/g, to: 'DFW-Software-Consulting' },
  { name: 'plugin id', from: /(?<![A-Za-z])cycstack(?![A-Za-z])/g, to: 'dfwsc-stack' },
  { name: 'CYC prefix identifier', from: /(?<![A-Za-z])CYC(?=[A-Z][a-z])/g, to: 'DFWSC' },
  { name: 'CYC upper', from: /(?<![A-Za-z])CYC(?![A-Za-z])/g, to: 'DFWSC' },
  { name: 'Cyc title', from: /(?<![A-Za-z])Cyc(?![A-Za-z])/g, to: 'Dfwsc' },
  { name: 'cyc lower', from: /(?<![A-Za-z])cyc(?![A-Za-z])/g, to: 'dfwsc' },
];

// Words that contain `cyc` but are not the brand. Exact case. The audit allows only these.
export const ALLOWED_FALSE_POSITIVES = [
  'lifecycle', 'Lifecycle', 'cycle', 'cycles', 'Cycle', 'Cycles', 'cyclic', 'bicycle', 'Bicycle', 'oldCycle',
];

// Brand patterns the audit rejects outside the keep-list. `craft` alone is an ordinary English
// word in the pin (the pin names two files for it, renamed in the product tree to skill-writing.md and design-rules.md), so only the brand compounds are tokens.
export const BRAND_PATTERNS = [
  { name: 'cyc', re: /[A-Za-z]*cyc[A-Za-z]*/gi, allowed: ALLOWED_FALSE_POSITIVES },
  { name: 'TheDThompsonDev', re: /TheDThompsonDev/gi },
  { name: 'Danny Thompson', re: /Danny\s+Thompson/gi },
  { name: 'craft brand', re: /craft[\s_-]*(?:stack|digital)/gi },
];

// Files the audit does not scan in the product tree (the map and tests must name old tokens).
export const KEEP_LIST = [
  'LICENSE', 'NOTICE.md', 'UPSTREAM.md', 'tools/rebrand/**',
  'test/rebrand-regeneration.test.mjs', 'test/rebrand-audit.test.mjs',
  // The one data module that names the other delivery gates' directories, and its test.
  'scripts/foreign-gates.mjs', 'test/coexistence.test.mjs',
];
// Files the audit does not scan in the vendor output (pure script output has only LICENSE).
export const VENDOR_KEEP_LIST = ['LICENSE'];

// Files copied byte for byte.
export const VERBATIM = ['LICENSE'];

// Bitmaps whose pixels show the upstream brand. Dropped; their one reference is removed below.
export const DROP_PATHS = [
  'docs/assets/cyc-workflow-diagram.png',
  'docs/assets/cyc-overview.png',
  'docs/assets/cyc-method-library.png',
];
// A path that exists only in a rebranded tree; used to tell "already rebranded" from "broken".
export const REBRANDED_MARKER = 'bin/dfwsc.mjs';

// Targeted one-off edits on the rebranded text of one (rebranded) path. `find` is replaced by
// `replace`; if `find` is absent the edit is accepted only when `applied` is present. Anything
// else stops the run with exit 2.
export const TARGETED_EDITS = [
  {
    name: 'drop link to dropped PNG',
    file: 'docs/assets/dfwsc-workflow.html',
    find: '      <a class="download" href="dfwsc-workflow-diagram.png" download>Save PNG</a>\n',
    replace: '',
    applied: 'Save SVG</a>\n    </div>',
  },
];
