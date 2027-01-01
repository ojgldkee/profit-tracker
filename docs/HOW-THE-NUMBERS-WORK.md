# How the numbers work

All money math is in `ledger.js`. Every rule below has a test in `tests/ledger.test.cjs`.

| Number | Rule |
| --- | --- |
| Day | The store's time zone (Pacific). Facebook's ad account uses the same zone, so days line up. |
| Sales | Money charged on orders placed that day, before refunds, with shipping. Each order once. |
| Refunds | Counted once, on the day the money went back. The day comes from the matching Reign refund or void. If none is found it stays on the order day and Trust check flags it. |
| Sales after refunds | Sales minus refunds. This is the number that equals Shopify's "Total sales" for a day. |
| Test and voided orders | Never counted. A test is an order Shopify marks as a test, or one that only holds a test product ("MID Test"). |
| Orders | Product orders. VIP charges are shown next to it, not inside it. Shopify counts both. |
| VIP money | Only charges that really went through (a Reign capture), less voids and refunds, at whatever was charged ($39.99, or $29.99 for older members). It is already inside Sales, so it is never added twice. |
| Expected VIP | Trials still running x the share of finished trials that paid x $39.99, after fees. Always shown apart and marked a guess. |
| Fees | The real fee when the app has one. If not: a guess of 8.7% + $0.30 per charge, marked "guess". A refunded sale still paid its fee. A voided one did not. |
| Product cost | The supplier cost on the order when there is one. If not, your saved cost for that many units of that product in the order. Never filled in from another quantity. |
| Cost missing | Profit still shows, marked "estimated". The guess uses that product's cost for another number of units, or your usual cost share if it has none. Guesses are never saved and never counted as real cost. |
| Bills | Other dated costs (software, processor monthly fees, chargeback alert fees). |
| Profit | Sales - refunds - product cost - fees - ad spend - bills. |
| ROAS | Product sales after refunds / ad spend. |
| ROAS with VIP | All sales after refunds (real VIP included) / ad spend. |

## Campaign labels

The label looks at the campaign's whole life, not one day. The app never changes an ad.

1. $35 spent with no sale: **Turn off**.
2. Under 7 days: profitable with VIP is **Keep**. Anything else is **Watch**, with "close to breakeven" or "far from breakeven" and the days left.
3. 7 days or more: losing money even with VIP is **Turn off**. Otherwise **Keep**.
4. No saved cost, or no product matched to the campaign name: **Watch**, because profit cannot be judged.

"With VIP" means real VIP money paid by that product's buyers, plus expected VIP for trials still running. When the expected part is used, the reason says "a guess".

## Looking at every page without real data

`tests/visual/run.cjs` opens every page at phone and computer size with made-up sample data and saves pictures.
It answers every network call itself, so it cannot read or change the real database.
