# Demo guide

There are two versions of the same demo. Both run the real check on a small sample shop, whose five
branches were written for the demo. Both work without internet.

| | Command | For |
|---|---|---|
| Terminal | `deyron demo` | Seeing the real product in ten seconds |
| Browser | `npm run demo`, or double-click `demo/start-demo.cmd` | Explaining it to someone |

Without Node or Git, open `demo/page/index.html`: it plays a recording of a real run.
`deyron demo --keep` keeps the sample project, so you can try other commands on it.

## The story

All five branches pass their own tests.

| Branch | Result | Why |
|---|---|---|
| `free-shipping` | Checked | Passes alone and with the others |
| `order-receipts` | Checked | Passes alone and with the others |
| `simplify-payments` | Your call | Deleted the test for declined cards. The original test fails on its code |
| `coupon-codes` | Blocked | Changes the same lines as `order-receipts` |
| `prices-in-cents` | Blocked | Counts in cents, while `free-shipping` counts in dollars. Git shows no conflict, but together a $20 order ships free |

## Showing the browser version

Run it once before you start, then reload the page. The check takes about 5 to 15 seconds.

| Time | Do | Say |
|---|---|---|
| 0:00 | Show the first screen | "DEYRON is for developers who have several AI agents working at once. It tests their branches alone and together. This is a small sample shop, and its five branches were staged." |
| 0:20 | Click **Check five sample branches** | "It is running the shop's own tests now. First on main, then on each branch, then with the branches merged." |
| 0:40 | Results appear, `prices-in-cents` is open | "All five pass alone. Blocked does not mean DEYRON failed: this branch counts in cents and another counts in dollars, so a $20 order would ship free. Git shows no conflict." |
| 1:05 | Click `simplify-payments` | "This one passes, but it removed the test for declined cards. DEYRON ran the original test on its code, and it fails. So a person decides." |
| 1:20 | Click `coupon-codes` | "This one edits the same lines as another branch. It says what to do next." |
| 1:30 | Point to **What to do next**, then scroll to **What this did not check** | "It suggests an order, and lists what it did not check. Passing tests do not prove the code is correct." |

If the live check fails or is slow, click **Play recorded run**. The page says that it is a recording.

## If they ask

| Question | Answer |
|---|---|
| Are these real agent branches? | No, they were written for the demo. The checking is real. |
| Has it found this in real projects? | It found real merge conflicts that GitHub did not show. It has not yet found a real case of branches that merge without conflicts but fail together, or of an agent weakening tests. |
| Is the code sent anywhere? | No. It runs on your computer. |
| Is it safe to run? | It runs the branches' code with your permissions, without a sandbox. |
| Is the browser page the product? | No. The product is the command line. The page explains it. |
