# Demo guide

The demo takes under two minutes. It runs the real prototype on a small sample shop.

## Before the call

1. Double-click `demo/start-demo.cmd`, or run `npm run demo`. Your browser opens.
2. Click **Check five sample branches** once to make sure it works, then reload the page.
3. Close other programs that use a lot of the computer. The check takes about 5 to 15 seconds.
4. If you share your screen, share only the demo tab. The notes page must stay private.

It works without internet. Needs Node 24 or newer and Git.

## What to say

| Time | Do | Say |
|---|---|---|
| 0:00 | Show the first screen | "DEYRON is for developers who have several AI agents working at once. It tests their branches alone and together, and shows what is ready to review. This is a small sample shop, and I staged its five branches for the demo." |
| 0:20 | Click **Check five sample branches** | "It is running the shop's own tests now. First on main, then on each branch, then with the branches merged." Point to each step as it lights up. |
| 0:40 | Results appear, `free-shipping` is open | "All five pass alone. Blocked does not mean DEYRON failed: this branch breaks when it meets another one. One counts in dollars, the other in cents, so a $20 order would ship free. Git shows no conflict." |
| 1:05 | Click `simplify-payments` | "This one passes, but it removed the test for declined cards. So a person decides." |
| 1:20 | Click `coupon-codes` | "This one edits the same lines as another branch. It says what to do next." |
| 1:30 | Point to **What to do next**, then scroll to **What this did not check** | "It suggests an order, and lists what it did not check. Passing tests do not prove the code is correct." |
| 1:45 | Stop | Say nothing. Let them react. |

Say these words the same way each time, so the 10 interviews can be compared.

## If something goes wrong

- **The live check fails or is slow:** click **Play recorded run**. It replays a real earlier
  run, and the page says so.
- **You cannot run it:** open `demo/page/index.html` directly. It plays the recording without
  Node or Git.
- **A branch shows a different result:** Windows sometimes refuses to start a program, which
  looks like a failed test. Say so, and play the recorded run.

## If they ask

| Question | Answer |
|---|---|
| Are these real agent branches? | No, they were written for the demo. The checking is real. |
| Has it found this in real projects? | It found real merge conflicts. It has not yet found a real case of branches that merge without conflicts but fail together, or of weakened tests. |
| Is the code sent anywhere? | No. It runs on your computer. |
| Is it safe to run? | It runs the branches' code with your permissions, without a sandbox. |
| Does this screen exist as a product? | No. The prototype is a command-line tool, and this page is for the demo. |

## If they want to try it

The code is not published yet, so agree on how to share it first. Then, in their project:

```
node path/to/deyron-agent/src/cli/main.ts check --run "npm test"
```
