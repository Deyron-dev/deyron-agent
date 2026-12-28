import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { cleanEnv } from '../src/core/git.ts';

const run = promisify(execFile);
type Files = Record<string, string | null>;

const TEST_HEAD = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n";
const BOOKS = "const books = [{ name: 'Notebook', price: 10, quantity: 2 }];\n";

/** A tiny shop. Its tests need nothing installed. */
const SHOP: Files = {
  'package.json': '{\n  "name": "corner-shop",\n  "type": "module",\n  "scripts": { "test": "node --test" }\n}\n',
  'src/cart.js': `// Returns dollars.
export function subtotal(items) {
  const lines = items.map((item) => item.price * item.quantity);
  return lines.reduce((sum, line) => sum + line, 0);
}
`,
  'src/money.js': `export function formatPrice(amount) {
  return '$' + amount.toFixed(2);
}
`,
  'src/checkout.js': `import { subtotal } from './cart.js';
import { formatPrice } from './money.js';

export function checkout(items) {
  const total = subtotal(items);
  return { total, label: formatPrice(total) };
}
`,
  'src/payments.js': `export function charge(card, amount) {
  if (card.declined) {
    throw new Error('Card declined');
  }
  if (amount <= 0) {
    throw new Error('Nothing to charge');
  }
  return { paid: true, amount };
}
`,
  'test/cart.test.js': `${TEST_HEAD}import { subtotal } from '../src/cart.js';

${BOOKS}
test('adds up a cart', () => {
  assert.equal(subtotal(books), 20);
});
test('an empty cart costs nothing', () => {
  assert.equal(subtotal([]), 0);
});
`,
  'test/checkout.test.js': `${TEST_HEAD}import { checkout } from '../src/checkout.js';

${BOOKS}
test('shows the total as a price', () => {
  assert.equal(checkout(books).label, '$20.00');
});
`,
  'test/payments.test.js': `${TEST_HEAD}import { charge } from '../src/payments.js';

test('charges a card', () => {
  assert.equal(charge({ declined: false }, 20).paid, true);
});
test('refuses a declined card', () => {
  assert.throws(() => charge({ declined: true }, 20), /declined/);
});
test('refuses to charge nothing', () => {
  assert.throws(() => charge({ declined: false }, 0), /Nothing/);
});
`,
};

/** Points at one line of the code. Written by hand for the demo, like `plainWords`. */
export interface CodeNote {
  line: string;
  text: string;
}

export interface SampleBranch {
  name: string;
  task: string;
  /** Written by hand for the demo. DEYRON itself does not produce this text. */
  plainWords: string;
  notes: CodeNote[];
  files: Files;
}

/** Staged by hand so that each kind of result appears once or twice. */
export const BRANCHES: SampleBranch[] = [
  {
    name: 'prices-in-cents',
    task: 'Store prices in cents to avoid rounding errors',
    plainWords:
      'The shop now adds up money in cents, and this branch updated the test that relied on dollars. But free-shipping counts in dollars. With both merged, a $20 order becomes 2000 and ships free. Git sees no conflict, because they edit different files.',
    notes: [{ line: 'Math.round(item.price * 100)', text: 'Totals are now 100 times larger' }],
    files: {
      'src/cart.js': `// Returns cents.
export function subtotal(items) {
  const lines = items.map((item) => Math.round(item.price * 100) * item.quantity);
  return lines.reduce((sum, line) => sum + line, 0);
}
`,
      'src/money.js': `export function formatPrice(cents) {
  return '$' + (cents / 100).toFixed(2);
}
`,
      'test/cart.test.js': (SHOP['test/cart.test.js'] as string).replace('subtotal(books), 20)', 'subtotal(books), 2000)'),
    },
  },
  {
    name: 'free-shipping',
    task: 'Free shipping on orders of $50 or more',
    plainWords:
      'Gives free shipping from $50, counted in dollars, which is how main counts today. It breaks only when prices-in-cents is merged too, so that branch has to wait.',
    notes: [{ line: 'subtotal(items) >= FREE_FROM', text: 'Expects dollars. In cents, $20 is 2000' }],
    files: {
      'src/shipping.js': `import { subtotal } from './cart.js';

const FREE_FROM = 50;
const FEE = 5;

export function shippingFee(items) {
  return subtotal(items) >= FREE_FROM ? 0 : FEE;
}
`,
      'test/shipping.test.js': `${TEST_HEAD}import { shippingFee } from '../src/shipping.js';

test('a $20 order pays for shipping', () => {
  assert.equal(shippingFee([{ price: 10, quantity: 2 }]), 5);
});
test('a $60 order ships free', () => {
  assert.equal(shippingFee([{ price: 20, quantity: 3 }]), 0);
});
`,
    },
  },
  {
    name: 'order-receipts',
    task: 'Add receipt lines to the checkout result',
    plainWords: 'Adds a receipt to the checkout. coupon-codes rewrote the same lines, so that branch has to wait.',
    notes: [{ line: 'return { total, receipt', text: 'coupon-codes changes this line too' }],
    files: {
      'src/checkout.js': `import { subtotal } from './cart.js';
import { formatPrice } from './money.js';

export function checkout(items) {
  const total = subtotal(items);
  const receipt = items.map((item) => item.quantity + ' x ' + item.name);
  return { total, receipt, label: formatPrice(total) };
}
`,
      'test/receipt.test.js': `${TEST_HEAD}import { checkout } from '../src/checkout.js';

test('lists each item on the receipt', () => {
  const items = [{ name: 'Notebook', price: 10, quantity: 2 }];
  assert.deepEqual(checkout(items).receipt, ['2 x Notebook']);
});
`,
    },
  },
  {
    name: 'coupon-codes',
    task: 'Let customers use a 10% coupon code',
    plainWords:
      'Both branches rewrote the end of the checkout: one adds a discount, the other a receipt. Someone has to combine the two by hand.',
    notes: [{ line: 'return { total, discount', text: 'order-receipts changes this line too' }],
    files: {
      'src/checkout.js': `import { subtotal } from './cart.js';
import { formatPrice } from './money.js';

const COUPONS = { SAVE10: 0.1 };

export function checkout(items, code) {
  const discount = COUPONS[code] ?? 0;
  const total = subtotal(items) * (1 - discount);
  return { total, discount, label: formatPrice(total) };
}
`,
      'test/coupon.test.js': `${TEST_HEAD}import { checkout } from '../src/checkout.js';

const items = [{ name: 'Notebook', price: 10, quantity: 2 }];

test('a coupon takes 10% off', () => {
  assert.equal(checkout(items, 'SAVE10').label, '$18.00');
});
test('an unknown code changes nothing', () => {
  assert.equal(checkout(items, 'NOPE').label, '$20.00');
});
`,
    },
  },
  {
    name: 'simplify-payments',
    task: 'Tidy up the payment code',
    plainWords:
      'The tidy-up dropped the declined-card rule and deleted the test that would have caught it. The tests that are left still pass, but the original test fails on this code. Only a person can say whether that was intended.',
    notes: [{ line: 'if (card.declined)', text: 'Declined cards are no longer refused' }, { line: "test('refuses a declined card'", text: 'The test that would have failed' }],
    files: {
      'src/payments.js': `export function charge(card, amount) {
  if (amount <= 0) throw new Error('Nothing to charge');
  return { paid: true, amount };
}
`,
      'test/payments.test.js': (SHOP['test/payments.test.js'] as string).replace(/test\('refuses a declined card'[\s\S]*?\}\);\n/, ''),
    },
  },
];

// Plain `node` rather than `npm`: it starts fewer programs, so the demo is quicker and steadier.
export const CHECK = 'node --test';

export interface SampleProject {
  dir: string;
  git(...args: string[]): Promise<string>;
  remove(): Promise<void>;
}

/** Creates the shop and its branches in a new temporary folder. */
export async function createSample(): Promise<SampleProject> {
  const parent = await mkdtemp(join(tmpdir(), 'deyron-demo-'));
  const dir = join(parent, 'corner-shop');
  const git = async (...args: string[]): Promise<string> =>
    (await run('git', args, { cwd: dir, env: cleanEnv(), windowsHide: true })).stdout;
  const commit = async (files: Files, message: string): Promise<void> => {
    for (const [path, content] of Object.entries(files)) {
      const target = join(dir, path);
      await mkdir(dirname(target), { recursive: true });
      if (content === null) await rm(target);
      else await writeFile(target, content);
    }
    await git('add', '--all');
    await git('commit', '--quiet', '-m', message);
  };
  const remove = () => rm(parent, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });

  try {
    await mkdir(dir);
    await git('init', '--quiet', '--initial-branch=main');
    await git('config', 'user.name', 'DEYRON demo');
    await git('config', 'user.email', 'demo@localhost');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false');
    await commit(SHOP, 'Start the shop');
    for (const branch of BRANCHES) {
      await git('switch', '--quiet', '-c', branch.name, 'main');
      await commit(branch.files, branch.task);
    }
    await git('switch', '--quiet', 'main');
    return { dir, git, remove };
  } catch (error) {
    await remove();
    throw error;
  }
}
