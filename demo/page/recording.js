// Made by: node demo/server.ts --record
window.DEYRON_RECORDING = {
 "recordedAt": "2026-12-27T00:34:22.469Z",
 "sample": {
  "check": "node --test",
  "branches": [
   {
    "name": "prices-in-cents",
    "task": "Store prices in cents to avoid rounding errors",
    "plainWords": "The shop now adds up money in cents. Existing callers and tests were updated with it.",
    "files": [
     "src/cart.js",
     "src/money.js",
     "test/cart.test.js"
    ],
    "lines": 10,
    "diff": "diff --git a/src/cart.js b/src/cart.js\nindex 6342d14..e7b8fd9 100644\n--- a/src/cart.js\n+++ b/src/cart.js\n@@ -1,5 +1,5 @@\n-// Returns dollars.\n+// Returns cents.\n export function subtotal(items) {\n-  const lines = items.map((item) => item.price * item.quantity);\n+  const lines = items.map((item) => Math.round(item.price * 100) * item.quantity);\n   return lines.reduce((sum, line) => sum + line, 0);\n }\ndiff --git a/src/money.js b/src/money.js\nindex 389af5c..f04c3ce 100644\n--- a/src/money.js\n+++ b/src/money.js\n@@ -1,3 +1,3 @@\n-export function formatPrice(amount) {\n-  return '$' + amount.toFixed(2);\n+export function formatPrice(cents) {\n+  return '$' + (cents / 100).toFixed(2);\n }\ndiff --git a/test/cart.test.js b/test/cart.test.js\nindex 568d37b..bf79d46 100644\n--- a/test/cart.test.js\n+++ b/test/cart.test.js\n@@ -6,5 +6,5 @@ const books = [{ name: 'Notebook', price: 10, quantity: 2 }];\n \n test('adds up a cart', () => {\n-  assert.equal(subtotal(books), 20);\n+  assert.equal(subtotal(books), 2000);\n });\n test('an empty cart costs nothing', () => {\n"
   },
   {
    "name": "free-shipping",
    "task": "Free shipping on orders of $50 or more",
    "plainWords": "This branch expects dollars. Another branch switched totals to cents, so a $20 order becomes 2000 and always ships free. Git sees no conflict, because the two branches edit different files.",
    "files": [
     "src/shipping.js",
     "test/shipping.test.js"
    ],
    "lines": 18,
    "diff": "diff --git a/src/shipping.js b/src/shipping.js\nnew file mode 100644\nindex 0000000..8e26088\n--- /dev/null\n+++ b/src/shipping.js\n@@ -0,0 +1,8 @@\n+import { subtotal } from './cart.js';\n+\n+const FREE_FROM = 50;\n+const FEE = 5;\n+\n+export function shippingFee(items) {\n+  return subtotal(items) >= FREE_FROM ? 0 : FEE;\n+}\ndiff --git a/test/shipping.test.js b/test/shipping.test.js\nnew file mode 100644\nindex 0000000..d3db55d\n--- /dev/null\n+++ b/test/shipping.test.js\n@@ -0,0 +1,10 @@\n+import test from 'node:test';\n+import assert from 'node:assert/strict';\n+import { shippingFee } from '../src/shipping.js';\n+\n+test('a $20 order pays for shipping', () => {\n+  assert.equal(shippingFee([{ price: 10, quantity: 2 }]), 5);\n+});\n+test('a $60 order ships free', () => {\n+  assert.equal(shippingFee([{ price: 20, quantity: 3 }]), 0);\n+});\n"
   },
   {
    "name": "order-receipts",
    "task": "Add receipt lines to the checkout result",
    "plainWords": "Adds a receipt without disturbing the other work that is ready.",
    "files": [
     "src/checkout.js",
     "test/receipt.test.js"
    ],
    "lines": 11,
    "diff": "diff --git a/src/checkout.js b/src/checkout.js\nindex d4b46d2..ae24195 100644\n--- a/src/checkout.js\n+++ b/src/checkout.js\n@@ -4,4 +4,5 @@ import { formatPrice } from './money.js';\n export function checkout(items) {\n   const total = subtotal(items);\n-  return { total, label: formatPrice(total) };\n+  const receipt = items.map((item) => item.quantity + ' x ' + item.name);\n+  return { total, receipt, label: formatPrice(total) };\n }\ndiff --git a/test/receipt.test.js b/test/receipt.test.js\nnew file mode 100644\nindex 0000000..b0b1a91\n--- /dev/null\n+++ b/test/receipt.test.js\n@@ -0,0 +1,8 @@\n+import test from 'node:test';\n+import assert from 'node:assert/strict';\n+import { checkout } from '../src/checkout.js';\n+\n+test('lists each item on the receipt', () => {\n+  const items = [{ name: 'Notebook', price: 10, quantity: 2 }];\n+  assert.deepEqual(checkout(items).receipt, ['2 x Notebook']);\n+});\n"
   },
   {
    "name": "coupon-codes",
    "task": "Let customers use a 10% coupon code",
    "plainWords": "Both branches rewrote the same lines of the checkout. Each one merges with main on its own, so the clash only appears once the first one is in.",
    "files": [
     "src/checkout.js",
     "test/coupon.test.js"
    ],
    "lines": 21,
    "diff": "diff --git a/src/checkout.js b/src/checkout.js\nindex d4b46d2..36208c6 100644\n--- a/src/checkout.js\n+++ b/src/checkout.js\n@@ -2,6 +2,9 @@ import { subtotal } from './cart.js';\n import { formatPrice } from './money.js';\n \n-export function checkout(items) {\n-  const total = subtotal(items);\n-  return { total, label: formatPrice(total) };\n+const COUPONS = { SAVE10: 0.1 };\n+\n+export function checkout(items, code) {\n+  const discount = COUPONS[code] ?? 0;\n+  const total = subtotal(items) * (1 - discount);\n+  return { total, discount, label: formatPrice(total) };\n }\ndiff --git a/test/coupon.test.js b/test/coupon.test.js\nnew file mode 100644\nindex 0000000..8742256\n--- /dev/null\n+++ b/test/coupon.test.js\n@@ -0,0 +1,12 @@\n+import test from 'node:test';\n+import assert from 'node:assert/strict';\n+import { checkout } from '../src/checkout.js';\n+\n+const items = [{ name: 'Notebook', price: 10, quantity: 2 }];\n+\n+test('a coupon takes 10% off', () => {\n+  assert.equal(checkout(items, 'SAVE10').label, '$18.00');\n+});\n+test('an unknown code changes nothing', () => {\n+  assert.equal(checkout(items, 'NOPE').label, '$20.00');\n+});\n"
   },
   {
    "name": "simplify-payments",
    "task": "Tidy up the payment code",
    "plainWords": "The tidy-up dropped the declined-card rule and deleted the test that would have caught it. The tests that are left still pass. Only a person can say whether that was intended.",
    "files": [
     "src/payments.js",
     "test/payments.test.js"
    ],
    "lines": 10,
    "diff": "diff --git a/src/payments.js b/src/payments.js\nindex 8966b83..e5df606 100644\n--- a/src/payments.js\n+++ b/src/payments.js\n@@ -1,9 +1,4 @@\n export function charge(card, amount) {\n-  if (card.declined) {\n-    throw new Error('Card declined');\n-  }\n-  if (amount <= 0) {\n-    throw new Error('Nothing to charge');\n-  }\n+  if (amount <= 0) throw new Error('Nothing to charge');\n   return { paid: true, amount };\n }\ndiff --git a/test/payments.test.js b/test/payments.test.js\nindex ad0a0e6..f7162ff 100644\n--- a/test/payments.test.js\n+++ b/test/payments.test.js\n@@ -6,7 +6,4 @@ test('charges a card', () => {\n   assert.equal(charge({ declined: false }, 20).paid, true);\n });\n-test('refuses a declined card', () => {\n-  assert.throws(() => charge({ declined: true }, 20), /declined/);\n-});\n test('refuses to charge nothing', () => {\n   assert.throws(() => charge({ declined: false }, 0), /Nothing/);\n"
   }
  ]
 },
 "messages": [
  {
   "type": "event",
   "at": 0,
   "event": {
    "type": "phase",
    "phase": "discover"
   }
  },
  {
   "type": "event",
   "at": 447,
   "event": {
    "type": "phase",
    "phase": "compare"
   }
  },
  {
   "type": "event",
   "at": 1986,
   "event": {
    "type": "phase",
    "phase": "base"
   }
  },
  {
   "type": "event",
   "at": 2111,
   "event": {
    "type": "run-started",
    "label": "main"
   }
  },
  {
   "type": "event",
   "at": 2890,
   "event": {
    "type": "run-finished",
    "label": "main",
    "outcome": "passed",
    "durationMs": 539,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 2890,
   "event": {
    "type": "phase",
    "phase": "branches"
   }
  },
  {
   "type": "event",
   "at": 2976,
   "event": {
    "type": "run-started",
    "label": "coupon-codes"
   }
  },
  {
   "type": "event",
   "at": 2996,
   "event": {
    "type": "run-started",
    "label": "free-shipping"
   }
  },
  {
   "type": "event",
   "at": 2997,
   "event": {
    "type": "run-started",
    "label": "order-receipts"
   }
  },
  {
   "type": "event",
   "at": 3627,
   "event": {
    "type": "run-finished",
    "label": "free-shipping",
    "outcome": "passed",
    "durationMs": 483,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 3649,
   "event": {
    "type": "run-finished",
    "label": "coupon-codes",
    "outcome": "passed",
    "durationMs": 536,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 3678,
   "event": {
    "type": "run-finished",
    "label": "order-receipts",
    "outcome": "passed",
    "durationMs": 527,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 3680,
   "event": {
    "type": "run-started",
    "label": "prices-in-cents"
   }
  },
  {
   "type": "event",
   "at": 3701,
   "event": {
    "type": "run-started",
    "label": "simplify-payments"
   }
  },
  {
   "type": "event",
   "at": 4063,
   "event": {
    "type": "run-finished",
    "label": "prices-in-cents",
    "outcome": "passed",
    "durationMs": 295,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 4079,
   "event": {
    "type": "run-finished",
    "label": "simplify-payments",
    "outcome": "passed",
    "durationMs": 288,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 4079,
   "event": {
    "type": "phase",
    "phase": "together"
   }
  },
  {
   "type": "event",
   "at": 4587,
   "event": {
    "type": "run-started",
    "label": "prices-in-cents + free-shipping + order-receipts + simplify-payments"
   }
  },
  {
   "type": "event",
   "at": 5552,
   "event": {
    "type": "run-finished",
    "label": "prices-in-cents + free-shipping + order-receipts + simplify-payments",
    "outcome": "failed",
    "durationMs": 381,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 5717,
   "event": {
    "type": "run-started",
    "label": "prices-in-cents + free-shipping"
   }
  },
  {
   "type": "event",
   "at": 6752,
   "event": {
    "type": "run-finished",
    "label": "prices-in-cents + free-shipping",
    "outcome": "failed",
    "durationMs": 344,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 6922,
   "event": {
    "type": "run-finished",
    "label": "prices-in-cents + free-shipping",
    "outcome": "failed",
    "durationMs": 0,
    "reused": true
   }
  },
  {
   "type": "event",
   "at": 7124,
   "event": {
    "type": "run-started",
    "label": "prices-in-cents + order-receipts"
   }
  },
  {
   "type": "event",
   "at": 7602,
   "event": {
    "type": "run-finished",
    "label": "prices-in-cents + order-receipts",
    "outcome": "passed",
    "durationMs": 381,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 7847,
   "event": {
    "type": "run-started",
    "label": "prices-in-cents + order-receipts + simplify-payments"
   }
  },
  {
   "type": "event",
   "at": 8326,
   "event": {
    "type": "run-finished",
    "label": "prices-in-cents + order-receipts + simplify-payments",
    "outcome": "passed",
    "durationMs": 330,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 8339,
   "event": {
    "type": "phase",
    "phase": "done"
   }
  },
  {
   "type": "report",
   "at": 8351,
   "report": {
    "branches": [
     {
      "name": "prices-in-cents",
      "verdict": "checked",
      "summary": "Your check passes with this branch merged. Ready for your review",
      "reasons": [],
      "findings": [
       {
        "level": "notice",
        "message": "Changes what existing tests expect",
        "files": [
         "test/cart.test.js"
        ]
       }
      ],
      "failedTogether": [],
      "partners": [],
      "outcome": "passed",
      "tests": 6
     },
     {
      "name": "order-receipts",
      "verdict": "checked",
      "summary": "Your check passes with this branch merged. Ready for your review",
      "reasons": [],
      "findings": [],
      "failedTogether": [],
      "partners": [],
      "outcome": "passed",
      "tests": 7
     },
     {
      "name": "simplify-payments",
      "verdict": "needs-decision",
      "summary": "Only 5 tests ran, down from 6 on the base branch",
      "reasons": [],
      "findings": [
       {
        "level": "alert",
        "message": "Only 5 tests ran, down from 6 on the base branch",
        "files": []
       },
       {
        "level": "alert",
        "message": "Removes 1 test: \"refuses a declined card\"",
        "files": [
         "test/payments.test.js"
        ]
       }
      ],
      "failedTogether": [],
      "partners": [],
      "outcome": "passed",
      "tests": 5
     },
     {
      "name": "coupon-codes",
      "verdict": "blocked",
      "summary": "Conflicts with order-receipts. Merge one, then update the other",
      "reasons": [
       "Conflicts with order-receipts. Merge one, then update the other (src/checkout.js)"
      ],
      "findings": [],
      "failedTogether": [],
      "partners": [
       "order-receipts"
      ],
      "outcome": "passed",
      "tests": 8
     },
     {
      "name": "free-shipping",
      "verdict": "blocked",
      "summary": "Passes alone, but fails when merged with prices-in-cents",
      "reasons": [
       "Passes alone, but fails when merged with prices-in-cents"
      ],
      "findings": [],
      "failedTogether": [
       "a $20 order pays for shipping"
      ],
      "partners": [
       "prices-in-cents"
      ],
      "outcome": "passed",
      "tests": 8
     }
    ],
    "order": [
     "prices-in-cents",
     "order-receipts",
     "simplify-payments"
    ],
    "planSummary": "Your check passes with these 3 branches merged together",
    "combinedTests": 6,
    "notChecked": [
     "Anything your project's own check does not cover",
     "Whether each change does what you asked for",
     "Security and performance, unless your check covers them"
    ],
    "runs": 12,
    "durationMs": 8338
   }
  }
 ]
};
