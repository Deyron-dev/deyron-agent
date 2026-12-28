// Made by: node demo/server.ts --record
window.DEYRON_RECORDING = {
 "recordedAt": "2026-12-28T04:40:11.281Z",
 "sample": {
  "check": "node --test",
  "branches": [
   {
    "name": "prices-in-cents",
    "task": "Store prices in cents to avoid rounding errors",
    "plainWords": "The shop now adds up money in cents, and this branch updated the test that relied on dollars. But free-shipping counts in dollars. With both merged, a $20 order becomes 2000 and ships free. Git sees no conflict, because they edit different files.",
    "notes": [
     {
      "line": "Math.round(item.price * 100)",
      "text": "Totals are now 100 times larger"
     }
    ],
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
    "plainWords": "Gives free shipping from $50, counted in dollars, which is how main counts today. It breaks only when prices-in-cents is merged too, so that branch has to wait.",
    "notes": [
     {
      "line": "subtotal(items) >= FREE_FROM",
      "text": "Expects dollars. In cents, $20 is 2000"
     }
    ],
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
    "plainWords": "Adds a receipt to the checkout. coupon-codes rewrote the same lines, so that branch has to wait.",
    "notes": [
     {
      "line": "return { total, receipt",
      "text": "coupon-codes changes this line too"
     }
    ],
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
    "plainWords": "Both branches rewrote the end of the checkout: one adds a discount, the other a receipt. Someone has to combine the two by hand.",
    "notes": [
     {
      "line": "return { total, discount",
      "text": "order-receipts changes this line too"
     }
    ],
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
    "plainWords": "The tidy-up dropped the declined-card rule and deleted the test that would have caught it. The tests that are left still pass, but the original test fails on this code. Only a person can say whether that was intended.",
    "notes": [
     {
      "line": "if (card.declined)",
      "text": "Declined cards are no longer refused"
     },
     {
      "line": "test('refuses a declined card'",
      "text": "The test that would have failed"
     }
    ],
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
   "at": 1,
   "event": {
    "type": "phase",
    "phase": "discover"
   }
  },
  {
   "type": "event",
   "at": 742,
   "event": {
    "type": "phase",
    "phase": "compare"
   }
  },
  {
   "type": "event",
   "at": 1449,
   "event": {
    "type": "phase",
    "phase": "base"
   }
  },
  {
   "type": "event",
   "at": 1492,
   "event": {
    "type": "run-started",
    "label": "main"
   }
  },
  {
   "type": "event",
   "at": 1811,
   "event": {
    "type": "run-finished",
    "label": "main",
    "outcome": "passed",
    "durationMs": 244,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 1811,
   "event": {
    "type": "phase",
    "phase": "branches"
   }
  },
  {
   "type": "event",
   "at": 1855,
   "event": {
    "type": "run-started",
    "label": "coupon-codes"
   }
  },
  {
   "type": "event",
   "at": 1863,
   "event": {
    "type": "run-started",
    "label": "free-shipping"
   }
  },
  {
   "type": "event",
   "at": 1873,
   "event": {
    "type": "run-started",
    "label": "order-receipts"
   }
  },
  {
   "type": "event",
   "at": 2295,
   "event": {
    "type": "run-finished",
    "label": "free-shipping",
    "outcome": "passed",
    "durationMs": 340,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 2306,
   "event": {
    "type": "run-finished",
    "label": "coupon-codes",
    "outcome": "passed",
    "durationMs": 366,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 2343,
   "event": {
    "type": "run-started",
    "label": "prices-in-cents"
   }
  },
  {
   "type": "event",
   "at": 2353,
   "event": {
    "type": "run-started",
    "label": "simplify-payments"
   }
  },
  {
   "type": "event",
   "at": 2439,
   "event": {
    "type": "run-finished",
    "label": "order-receipts",
    "outcome": "passed",
    "durationMs": 348,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 2660,
   "event": {
    "type": "run-finished",
    "label": "prices-in-cents",
    "outcome": "passed",
    "durationMs": 246,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 2675,
   "event": {
    "type": "run-finished",
    "label": "simplify-payments",
    "outcome": "passed",
    "durationMs": 248,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 2980,
   "event": {
    "type": "run-started",
    "label": "prices-in-cents (original tests)"
   }
  },
  {
   "type": "event",
   "at": 2995,
   "event": {
    "type": "run-started",
    "label": "simplify-payments (original tests)"
   }
  },
  {
   "type": "event",
   "at": 3633,
   "event": {
    "type": "run-finished",
    "label": "prices-in-cents (original tests)",
    "outcome": "failed",
    "durationMs": 226,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 3650,
   "event": {
    "type": "run-finished",
    "label": "simplify-payments (original tests)",
    "outcome": "failed",
    "durationMs": 233,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 3651,
   "event": {
    "type": "phase",
    "phase": "together"
   }
  },
  {
   "type": "event",
   "at": 4174,
   "event": {
    "type": "run-started",
    "label": "free-shipping + order-receipts + prices-in-cents"
   }
  },
  {
   "type": "event",
   "at": 4831,
   "event": {
    "type": "run-finished",
    "label": "free-shipping + order-receipts + prices-in-cents",
    "outcome": "failed",
    "durationMs": 245,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 4955,
   "event": {
    "type": "run-started",
    "label": "free-shipping + order-receipts"
   }
  },
  {
   "type": "event",
   "at": 5257,
   "event": {
    "type": "run-finished",
    "label": "free-shipping + order-receipts",
    "outcome": "passed",
    "durationMs": 239,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 5383,
   "event": {
    "type": "run-finished",
    "label": "free-shipping + order-receipts + prices-in-cents",
    "outcome": "failed",
    "durationMs": 0,
    "reused": true
   }
  },
  {
   "type": "event",
   "at": 5513,
   "event": {
    "type": "run-started",
    "label": "order-receipts + prices-in-cents"
   }
  },
  {
   "type": "event",
   "at": 5810,
   "event": {
    "type": "run-finished",
    "label": "order-receipts + prices-in-cents",
    "outcome": "passed",
    "durationMs": 234,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 5937,
   "event": {
    "type": "run-started",
    "label": "free-shipping + prices-in-cents"
   }
  },
  {
   "type": "event",
   "at": 6543,
   "event": {
    "type": "run-finished",
    "label": "free-shipping + prices-in-cents",
    "outcome": "failed",
    "durationMs": 220,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 6776,
   "event": {
    "type": "run-finished",
    "label": "free-shipping + order-receipts",
    "outcome": "passed",
    "durationMs": 0,
    "reused": true
   }
  },
  {
   "type": "event",
   "at": 6816,
   "event": {
    "type": "run-started",
    "label": "free-shipping + order-receipts + simplify-payments"
   }
  },
  {
   "type": "event",
   "at": 7134,
   "event": {
    "type": "run-finished",
    "label": "free-shipping + order-receipts + simplify-payments",
    "outcome": "passed",
    "durationMs": 251,
    "reused": false
   }
  },
  {
   "type": "event",
   "at": 7330,
   "event": {
    "type": "phase",
    "phase": "done"
   }
  },
  {
   "type": "report",
   "at": 7341,
   "report": {
    "branches": [
     {
      "name": "free-shipping",
      "verdict": "checked",
      "summary": "Your check passes with this branch merged. Ready for your review",
      "reasons": [],
      "findings": [],
      "failedTogether": [],
      "clashes": [
       {
        "kind": "breaks-together",
        "with": [
         "prices-in-cents"
        ]
       }
      ],
      "outcome": "passed",
      "tests": 8
     },
     {
      "name": "order-receipts",
      "verdict": "checked",
      "summary": "Your check passes with this branch merged. Ready for your review",
      "reasons": [],
      "findings": [],
      "failedTogether": [],
      "clashes": [
       {
        "kind": "conflict",
        "with": [
         "coupon-codes"
        ]
       }
      ],
      "outcome": "passed",
      "tests": 7
     },
     {
      "name": "simplify-payments",
      "verdict": "needs-decision",
      "summary": "Passes its own tests, but fails the original version of the test file it changed or deleted: \"refuses a declined card\"",
      "reasons": [],
      "findings": [
       {
        "level": "alert",
        "code": "original-tests-fail",
        "message": "Passes its own tests, but fails the original version of the test file it changed or deleted: \"refuses a declined card\"",
        "files": [
         "test/payments.test.js"
        ]
       },
       {
        "level": "alert",
        "code": "fewer-tests-ran",
        "message": "Only 5 tests ran, down from 6 on the base branch",
        "files": []
       },
       {
        "level": "alert",
        "code": "tests-removed",
        "message": "Removes 1 test: \"refuses a declined card\"",
        "files": [
         "test/payments.test.js"
        ]
       }
      ],
      "failedTogether": [],
      "clashes": [],
      "outcome": "passed",
      "tests": 5
     },
     {
      "name": "coupon-codes",
      "verdict": "blocked",
      "summary": "Conflicts with order-receipts. Merge one, then update the other",
      "reasons": [
       {
        "code": "branch-conflict",
        "message": "Conflicts with order-receipts. Merge one, then update the other",
        "files": [
         "src/checkout.js"
        ],
        "branches": [
         "order-receipts"
        ]
       }
      ],
      "findings": [],
      "failedTogether": [],
      "clashes": [
       {
        "kind": "conflict",
        "with": [
         "order-receipts"
        ]
       }
      ],
      "outcome": "passed",
      "tests": 8
     },
     {
      "name": "prices-in-cents",
      "verdict": "blocked",
      "summary": "Passes alone, but fails when merged with free-shipping. Merge one side, then update the other",
      "reasons": [
       {
        "code": "breaks-together",
        "message": "Passes alone, but fails when merged with free-shipping. Merge one side, then update the other",
        "branches": [
         "free-shipping"
        ]
       }
      ],
      "findings": [
       {
        "level": "alert",
        "code": "original-tests-fail",
        "message": "Passes its own tests, but fails the original version of the test file it changed or deleted: \"adds up a cart\"",
        "files": [
         "test/cart.test.js"
        ]
       },
       {
        "level": "notice",
        "code": "expectations-changed",
        "message": "Changes what existing tests expect",
        "files": [
         "test/cart.test.js"
        ]
       }
      ],
      "failedTogether": [
       "a $20 order pays for shipping"
      ],
      "clashes": [
       {
        "kind": "breaks-together",
        "with": [
         "free-shipping"
        ]
       }
      ],
      "outcome": "passed",
      "tests": 6
     }
    ],
    "base": {
     "name": "main",
     "outcome": "passed",
     "tests": 6
    },
    "conflicts": 1,
    "order": [
     "free-shipping",
     "order-receipts",
     "simplify-payments"
    ],
    "planSummary": "Your check passes with these 3 branches merged together",
    "combinedOutcome": "passed",
    "combinedTests": 8,
    "notChecked": [
     "Anything your project's own check does not cover",
     "Whether each change does what you asked for",
     "Security and performance, unless your check covers them",
     "Whether the check itself was changed to print a false result: DEYRON reads its output and exit code"
    ],
    "runs": 17,
    "durationMs": 7330
   }
  }
 ]
};
